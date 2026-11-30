import { expect, test, type ElectronApplication } from "@playwright/test";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";
import {
  createAppleFixture,
  noteA,
  publicBlobs,
} from "../src-electron/main/importers/apple-notes/__tests__/fixture";

test.skip(
  process.env.TAU_APPLE_NOTES_PRODUCTION_STRESS !== "1",
  "显式执行 Apple Notes/WAL 容量验证"
);
test("streams a large WAL-backed Apple Notes store and real body corpus without loading unrelated blobs", async () => {
  test.setTimeout(30 * 60_000);
  const pages = Number(process.env.TAU_APPLE_NOTES_STRESS_NOTES ?? 5000),
    ignoredMiB = Number(process.env.TAU_APPLE_NOTES_STRESS_IGNORED_MIB ?? 768),
    assetMiB = Number(process.env.TAU_APPLE_NOTES_STRESS_ASSET_MIB ?? 64),
    count = pages + 13;
  const directory = await createSandbox("tau-apple-scale-");
  let running: ElectronApplication | undefined;
  let source: Awaited<ReturnType<typeof createAppleFixture>> | undefined,
    timer: ReturnType<typeof setInterval> | undefined;
  try {
    const root = join(directory, "backup");
    source = await createAppleFixture(root, { public: true, wal: true });
    if (!source.db) throw new Error("Expected the live WAL test database");
    const data = await readFile(join(publicBlobs, "text_decorations_gzipped.bin"));
    source.db.exec("BEGIN");
    const insert = source.db.prepare(
        "INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZFOLDER) VALUES(?,3,?,?,?)"
      ),
      insertData = source.db.prepare("INSERT INTO ZICNOTEDATA VALUES(?,?,?)");
    for (let index = 0; index < pages; index++) {
      const id = 1000 + index;
      insert.run(id, `SCALE-${index}`, `Stored scale ${index}`, source.folder);
      insertData.run(id, id, data);
    }
    source.db.exec("COMMIT; ALTER TABLE ZICCLOUDSYNCINGOBJECT ADD COLUMN ZSERVERRECORDDATA BLOB");
    source.db
      .prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZSERVERRECORDDATA=zeroblob(?) WHERE Z_PK=?")
      .run(ignoredMiB * 1048576, source.ids.get(noteA)!);
    const binary = join(root, "Accounts/ACCOUNT-1/Media/MEDIA-FILE/file.bin"),
      stream = createWriteStream(binary),
      hash = createHash("sha256"),
      chunk = Buffer.alloc(65536, 117);
    for (let offset = 0; offset < assetMiB * 1048576; offset += chunk.length) {
      hash.update(chunk);
      if (!stream.write(chunk)) await once(stream, "drain");
    }
    stream.end();
    await once(stream, "finish");
    const expectedHash = hash.digest("hex");
    const sourceBytes = (await stat(source.file)).size + (await stat(source.file + "-wal")).size;
    const { app, page } = await launch(
      directory,
      await availablePort(),
      value => {
        running = value;
      },
      undefined,
      "bootstrap-import-scale.cjs"
    );
    const heapLimit = await page.evaluate(
      () =>
        (performance as Performance & { memory: { jsHeapSizeLimit: number } }).memory
          .jsHeapSizeLimit / 1048576
    );
    expect(heapLimit).toBeLessThan(700);
    const pid = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find(window => window.isVisible())!
        .webContents.getOSProcessId()
    );
    let phase = "scan",
      sampling = false;
    const peaks: Record<string, { mainMiB: number; rendererMiB: number }> = {};
    const sample = async () => {
      if (sampling) return;
      sampling = true;
      try {
        const memory = await app.evaluate(({ app }, pid) => {
          const metrics = app.getAppMetrics();
          return {
            mainMiB:
              metrics.find(metric => metric.type === "Browser")!.memory.workingSetSize / 1024,
            rendererMiB: metrics.find(metric => metric.pid === pid)!.memory.workingSetSize / 1024,
          };
        }, pid);
        const previous = peaks[phase] ?? { mainMiB: 0, rendererMiB: 0 };
        peaks[phase] = {
          mainMiB: Math.max(previous.mainMiB, memory.mainMiB),
          rendererMiB: Math.max(previous.rendererMiB, memory.rendererMiB),
        };
      } finally {
        sampling = false;
      }
    };
    await sample();
    timer = setInterval(() => {
      void sample().catch(() => undefined);
    }, 500);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, source.file);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog"),
      start = performance.now();
    await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
      timeout: 10 * 60_000,
    });
    const scanned = performance.now();
    await sample();
    phase = "write";
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard
      .getByRole("button", {
        name: `导入 ${count.toLocaleString("zh-CN")} 篇`,
        exact: true,
      })
      .click();
    await expect(
      wizard.getByText(new RegExp(`^已导入 ${count.toLocaleString("zh-CN")} 篇到`))
    ).toBeVisible({ timeout: 10 * 60_000 });
    const written = performance.now();
    await sample();
    const home = join(directory, "home/.editor"),
      db = new DatabaseSync(join(home, "data.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_import_origins WHERE importer_id='tau:apple-notes'"
          )
          .get()?.n
      ).toBe(count);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM content_snapshots WHERE content LIKE '%tau-import-%'")
          .get()?.n
      ).toBe(0);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM content_snapshots WHERE length(content)>16777216")
          .get()?.n
      ).toBe(0);
      const files = (await readdir(join(home, "resources"))).filter(name => name.endsWith(".bin"));
      expect(files).toHaveLength(1);
      const asset = join(home, "resources", files[0]);
      expect((await stat(asset)).size).toBe(assetMiB * 1048576);
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(asset)) digest.update(chunk);
      expect(digest.digest("hex")).toBe(expectedHash);
      phase = "undo";
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect
        .poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n, {
          timeout: 5 * 60_000,
        })
        .toBe(0);
      await sample();
      expect(Math.max(...Object.values(peaks).map(peak => peak.mainMiB))).toBeLessThan(1536);
      expect(Math.max(...Object.values(peaks).map(peak => peak.rendererMiB))).toBeLessThan(1536);
      const output = resolve("output/import-scale");
      await mkdir(output, { recursive: true });
      const report = {
        status: "passed",
        pages,
        count,
        sourceBytes,
        ignoredMiB,
        assetMiB,
        generatedFrom:
          "constructed Core Data with unchanged public note/table blobs; repeated original note body; unrelated zero blob; opaque streamed binary",
        rendererHeapLimitMiB: heapLimit,
        sampledPeaks: peaks,
        scanSeconds: (scanned - start) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      await writeFile(
        join(output, `apple-notes-production-${count}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log(JSON.stringify(report));
    } finally {
      db.close();
    }
  } finally {
    if (timer) clearInterval(timer);
    source?.close();
    await disposeSandbox(directory, running);
  }
});

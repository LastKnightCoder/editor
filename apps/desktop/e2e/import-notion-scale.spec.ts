import { expect, test, type ElectronApplication } from "@playwright/test";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import AdmZip from "adm-zip";
import { ZipWriter, TextReader, Uint8ArrayReader, configure } from "@zip.js/zip.js";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test.skip(process.env.TAU_NOTION_STRESS !== "1", "显式执行真实结构容量验证");
test("imports replicated complex Notion HTML through a capped production renderer and streamed nested archive", async () => {
  test.setTimeout(30 * 60_000);
  const groups = Number(process.env.TAU_NOTION_STRESS_GROUPS ?? 250),
    count = groups * 4;
  const directory = await createSandbox("tau-notion-scale-");
  let running: ElectronApplication | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const outer = new AdmZip(
      await readFile(resolve("src/importers/__tests__/fixtures/upstream/notion-testspace.zip"))
    );
    const source = new AdmZip(
      outer
        .getEntries()
        .find(entry => entry.entryName.endsWith(".zip"))!
        .getData()
    );
    const templates = source
      .getEntries()
      .filter(entry => !entry.isDirectory && !entry.entryName.endsWith("/index.html"))
      .map(entry => ({
        name: entry.entryName.split("/").slice(1).join("/"),
        bytes: entry.getData(),
      }));
    const asset = join(directory, "shared.bin"),
      stream = createWriteStream(asset),
      expectedHash = createHash("sha256");
    const assetBytes = 64 * 1048576;
    for (let done = 0; done < assetBytes; done += 65536) {
      const bytes = Buffer.alloc(65536, 117);
      expectedHash.update(bytes);
      if (!stream.write(bytes)) await once(stream, "drain");
    }
    stream.end();
    await once(stream, "finish");
    configure({ useWebWorkers: false });
    const innerPath = join(directory, "inner.zip"),
      zip = new ZipWriter(Writable.toWeb(createWriteStream(innerPath)));
    let sourceBodyBytes = 0;
    for (let index = 0; index < groups; index++)
      for (const entry of templates) {
        const name = `group-${String(index).padStart(5, "0")}/${entry.name}`;
        if (name.endsWith(".html")) {
          let text = entry.bytes.toString("utf8");
          if (entry.name.includes("/Attachment Tests "))
            text = text.replace(
              "</div></article>",
              '<figure><div class="source"><a href="../../shared.bin">共享大文件</a></div></figure></div></article>'
            );
          sourceBodyBytes += Buffer.byteLength(text);
          await zip.add(name, new TextReader(text));
        } else await zip.add(name, new Uint8ArrayReader(entry.bytes));
      }
    await zip.add(
      "shared.bin",
      Readable.toWeb(createReadStream(asset)) as ReadableStream<Uint8Array>
    );
    await zip.close();
    const selected = join(directory, "notion.zip"),
      envelope = new ZipWriter(Writable.toWeb(createWriteStream(selected)));
    await envelope.add(
      "Export-950ad927-7171-4abf-9001-821e5310d286-Part-1.zip",
      Readable.toWeb(createReadStream(innerPath)) as ReadableStream<Uint8Array>
    );
    await envelope.close();
    const { app, page } = await launch(
      directory,
      await availablePort(),
      value => {
        running = value;
      },
      undefined,
      "bootstrap-import-scale.cjs"
    );
    const heap = await page.evaluate(
      () =>
        (
          performance as Performance & {
            memory: { jsHeapSizeLimit: number; usedJSHeapSize: number };
          }
        ).memory.jsHeapSizeLimit
    );
    expect(heap / 1048576).toBeLessThan(700);
    const pid = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find(window => window.isVisible())!
        .webContents.getOSProcessId()
    );
    let phase = "scan",
      sampling = false;
    const peaks: Record<string, { mainMiB: number; rendererMiB: number; rendererHeapMiB: number }> =
      {};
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
        const used = await page.evaluate(
          () =>
            (
              performance as Performance & {
                memory: { usedJSHeapSize: number };
              }
            ).memory.usedJSHeapSize / 1048576
        );
        const previous = peaks[phase] ?? {
          mainMiB: 0,
          rendererMiB: 0,
          rendererHeapMiB: 0,
        };
        peaks[phase] = {
          mainMiB: Math.max(previous.mainMiB, memory.mainMiB),
          rendererMiB: Math.max(previous.rendererMiB, memory.rendererMiB),
          rendererHeapMiB: Math.max(previous.rendererHeapMiB, used),
        };
      } finally {
        sampling = false;
      }
    };
    await sample();
    timer = setInterval(() => {
      void sample().catch(() => {});
    }, 500);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, selected);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog"),
      started = performance.now();
    await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
      timeout: 12 * 60_000,
    });
    const scanned = performance.now();
    await sample();
    phase = "write";
    await wizard
      .getByRole("button", {
        name: new RegExp(`^导入 ${count.toLocaleString("zh-CN")} 篇$`),
      })
      .click();
    await expect(
      wizard.getByText(new RegExp(`^已导入 ${count.toLocaleString("zh-CN")} 篇到`))
    ).toBeVisible({ timeout: 12 * 60_000 });
    const written = performance.now();
    await sample();
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_import_origins WHERE importer_id='tau:notion-html'"
          )
          .get()?.n
      ).toBe(count);
      expect(db.prepare("SELECT count(*) AS n FROM document_task_identities").get()?.n).toBe(
        groups
      );
      expect(db.prepare("SELECT reason FROM document_task_projection_errors").all()).toEqual([]);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_snapshots WHERE content LIKE '%tau-import-%' OR content LIKE '%TAUIMPORT%'"
          )
          .get()?.n
      ).toBe(0);
      const resources = join(directory, "home/.editor/resources"),
        names = await readdir(resources),
        large = names.filter(name => name.endsWith(".bin"));
      expect(large).toHaveLength(1);
      expect((await stat(join(resources, large[0]))).size).toBe(assetBytes);
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(join(resources, large[0]))) hash.update(bytes);
      expect(hash.digest("hex")).toBe(expectedHash.digest("hex"));
      phase = "undo";
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect
        .poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n, {
          timeout: 6 * 60_000,
        })
        .toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(0);
      await sample();
      const output = resolve("output/import-scale");
      await mkdir(output, { recursive: true });
      const report = {
        count,
        groups,
        generatedFrom: "replicated original Notion testspace HTML and image bytes",
        sourceBodyBytes,
        assetBytes,
        rendererHeapLimitMiB: heap / 1048576,
        sampledPeaks: peaks,
        scanSeconds: (scanned - started) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      await writeFile(
        join(output, `notion-production-${count}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log(JSON.stringify(report));
      expect(Math.max(...Object.values(peaks).map(peak => peak.rendererMiB))).toBeLessThan(1536);
    } finally {
      db.close();
    }
  } finally {
    if (timer) clearInterval(timer);
    await disposeSandbox(directory, running);
  }
});

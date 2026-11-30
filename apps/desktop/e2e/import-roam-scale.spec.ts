import { expect, test, type ElectronApplication } from "@playwright/test";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test.skip(process.env.TAU_ROAM_STRESS !== "1", "显式执行大图谱容量验证");
test("streams a large single Roam JSON graph through the production worker with bounded heaps and undo", async () => {
  test.setTimeout(45 * 60_000);
  const count = Number(process.env.TAU_ROAM_STRESS_PAGES ?? 5000);
  const directory = await createSandbox("tau-roam-scale-");
  let running: ElectronApplication | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let ended = false,
    writes = Promise.resolve();
  let checkpoint: (
    status: "running" | "failed" | "passed",
    error?: string
  ) => Promise<void> = async () => undefined;
  try {
    const template = JSON.parse(
      await readFile(
        resolve("src/importers/__tests__/fixtures/upstream/roam/small-test-graph.json"),
        "utf8"
      )
    )[0];
    const source = join(directory, "roam");
    await mkdir(source);
    const file = join(source, "graph.json"),
      stream = createWriteStream(file);
    stream.write("[");
    for (let index = 0; index < count; index++) {
      const page = structuredClone(template);
      page.title = `Theme Tester ${index}`;
      page.uid = `scale-page-${index}`;
      const stack = [...(page.children ?? [])];
      while (stack.length) {
        const block = stack.pop();
        if (block.uid) block.uid = `${index}-${block.uid}`;
        stack.push(...(block.children ?? []));
      }
      page.children.push({
        string: `[[Theme Tester ${(index + 1) % count}]]`,
        uid: `scale-link-${index}`,
      });
      if (index === 0 || index === count - 1)
        page.children.push({
          string: "![Shared audio](shared.wav)",
          uid: `asset-${index}`,
        });
      if (!stream.write((index ? "," : "") + JSON.stringify(page))) await once(stream, "drain");
    }
    stream.end("]");
    await once(stream, "finish");
    const asset = join(source, "shared.wav"),
      assetStream = createWriteStream(asset),
      expected = createHash("sha256");
    const payload = 64 * 1048576,
      header = Buffer.alloc(44);
    header.write("RIFF");
    header.writeUInt32LE(payload + 36, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(8000, 24);
    header.writeUInt32LE(8000, 28);
    header.writeUInt16LE(1, 32);
    header.writeUInt16LE(8, 34);
    header.write("data", 36);
    header.writeUInt32LE(payload, 40);
    assetStream.write(header);
    expected.update(header);
    const silence = Buffer.alloc(65536, 128);
    for (let offset = 0; offset < payload; offset += silence.length) {
      expected.update(silence);
      if (!assetStream.write(silence)) await once(assetStream, "drain");
    }
    assetStream.end();
    await once(assetStream, "finish");
    const expectedHash = expected.digest("hex"),
      sourceBytes = (await stat(file)).size;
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
    const output = resolve("output/import-scale"),
      startedAt = performance.now();
    await mkdir(output, { recursive: true });
    checkpoint = (status, error) => {
      const json = JSON.stringify(
        {
          status,
          error,
          count,
          sourceBytes,
          phase,
          elapsedSeconds: (performance.now() - startedAt) / 1000,
          rendererHeapLimitMiB: heapLimit,
          sampledPeaks: peaks,
        },
        null,
        2
      );
      writes = writes.then(() => writeFile(join(output, `roam-progress-${count}.json`), json));
      return writes;
    };
    let lastCheckpoint = 0;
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
        if (!ended && performance.now() - lastCheckpoint > 10_000) {
          lastCheckpoint = performance.now();
          await checkpoint("running");
        }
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
    }, source);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog"),
      start = performance.now();
    await wizard.getByRole("button", { name: "选择文件夹…", exact: true }).click();
    await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
      timeout: 15 * 60_000,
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
    ).toBeVisible({ timeout: 25 * 60_000 });
    const written = performance.now();
    await sample();
    const data = join(directory, "home/.editor"),
      db = new DatabaseSync(join(data, "data.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_import_origins WHERE importer_id='tau:roam-json'"
          )
          .get()?.n
      ).toBe(count);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM content_snapshots WHERE content LIKE '%tau-import-%'")
          .get()?.n
      ).toBe(0);
      // Each page has one independently expected successor, including the wrap-around edge.
      for (let from = 0; from < count; from++) {
        const target = db
          .prepare("SELECT id FROM articles WHERE title=?")
          .get(`Theme Tester ${(from + 1) % count}`);
        const content = db
          .prepare(
            "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title=?"
          )
          .get(`Theme Tester ${from}`);
        if (!target || !content) throw new Error(`Missing imported Roam chain member ${from}`);
        const links: number[] = [];
        const visit = (value: unknown) => {
          if (!value || typeof value !== "object") return;
          if (Array.isArray(value)) {
            for (const child of value) visit(child);
            return;
          }
          const node = value as {
            type?: string;
            refId?: number;
            children?: unknown;
          };
          if (node.type === "content-link" && typeof node.refId === "number")
            links.push(node.refId);
          visit(node.children);
        };
        visit(JSON.parse(String(content.content)));
        expect(links).toContain(target.id);
      }
      const copies = (await readdir(join(data, "resources"))).filter(name => name.endsWith(".wav"));
      expect(copies).toHaveLength(1);
      expect((await stat(join(data, "resources", copies[0]))).size).toBe(payload + 44);
      const digest = createHash("sha256");
      for await (const chunk of createReadStream(join(data, "resources", copies[0])))
        digest.update(chunk);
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
      const report = {
        count,
        sourceBytes,
        generatedFrom:
          "real contributed theme-testing page replicated with distinct identities and added cross-page links; valid 64-MiB PCM WAV",
        rendererHeapLimitMiB: heapLimit,
        sampledPeaks: peaks,
        scanSeconds: (scanned - start) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      expect(Math.max(...Object.values(peaks).map(peak => peak.mainMiB))).toBeLessThan(1536);
      expect(Math.max(...Object.values(peaks).map(peak => peak.rendererMiB))).toBeLessThan(1536);
      ended = true;
      await checkpoint("passed");
      await writeFile(
        join(output, `roam-production-${count}.json`),
        JSON.stringify({ status: "passed", ...report }, null, 2)
      );
      console.log(JSON.stringify(report));
    } finally {
      db.close();
    }
  } catch (error) {
    ended = true;
    await checkpoint("failed", error instanceof Error ? error.message : String(error));
    throw error;
  } finally {
    if (timer) clearInterval(timer);
    await disposeSandbox(directory, running);
  }
});

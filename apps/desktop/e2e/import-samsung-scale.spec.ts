import { expect, test, type ElectronApplication } from "@playwright/test";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { ZipWriter, Uint8ArrayReader, configure } from "@zip.js/zip.js";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test.skip(process.env.TAU_SAMSUNG_STRESS !== "1", "显式执行 SDOCX 复杂语料容量验证");
test("imports a large archive of replicated original SDOCX notes with bounded heaps and complete undo", async () => {
  test.setTimeout(30 * 60_000);
  const groups = Number(process.env.TAU_SAMSUNG_STRESS_GROUPS ?? 250),
    count = groups * 4;
  const directory = await createSandbox("tau-samsung-scale-");
  let running: ElectronApplication | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const root = resolve("src/importers/__tests__/fixtures/upstream/samsung"),
      names = [
        "01-basic-formatting.sdocx",
        "02-shapes-and-dot-calibration.sdocx",
        "03-image-placement.sdocx",
        "04-marker4-highlighter.sdocx",
      ];
    const fixtures = await Promise.all(
      names.map(async name => ({
        name,
        bytes: await readFile(join(root, name)),
      }))
    );
    const selected = join(directory, "samsung.zip");
    configure({ useWebWorkers: false });
    const zip = new ZipWriter(Writable.toWeb(createWriteStream(selected)));
    for (let index = 0; index < groups; index++)
      for (const file of fixtures)
        await zip.add(`group-${index}/${file.name}`, new Uint8ArrayReader(file.bytes), {
          level: 0,
        });
    await zip.close();
    const sourceBytes = (await stat(selected)).size;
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
    }, selected);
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
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_import_origins WHERE importer_id='tau:samsung-notes'"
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
          .prepare(
            'SELECT count(*) AS n FROM content_snapshots WHERE content LIKE \'%"type":"table"%\''
          )
          .get()?.n
      ).toBe(groups);
      expect(
        db
          .prepare(
            'SELECT count(*) AS n FROM content_snapshots WHERE content LIKE \'%"type":"inline-image"%\''
          )
          .get()?.n
      ).toBe(groups);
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
        groups,
        count,
        sourceBytes,
        generatedFrom:
          "four original SDOCX compatibility files replicated unchanged inside an outer ZIP",
        rendererHeapLimitMiB: heapLimit,
        sampledPeaks: peaks,
        scanSeconds: (scanned - start) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      await writeFile(
        join(output, `samsung-production-${count}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log(JSON.stringify(report));
    } finally {
      db.close();
    }
  } finally {
    if (timer) clearInterval(timer);
    await disposeSandbox(directory, running);
  }
});

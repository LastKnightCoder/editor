import { expect, test, type ElectronApplication } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, open, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test.skip(process.env.TAU_ONENOTE_PRODUCTION_STRESS !== "1", "显式执行大分区与多页面容量验证");
test("imports repeated real ink sections and large file-backed OneNote/CAB inputs through the production worker", async () => {
  test.setTimeout(30 * 60_000);
  const sections = Number(process.env.TAU_ONENOTE_STRESS_SECTIONS ?? 500),
    count = sections * 2 + 2;
  const directory = await createSandbox("tau-one-scale-");
  let running: ElectronApplication | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const root = resolve("src/importers/__tests__/fixtures/upstream/onenote"),
      source = join(directory, "source");
    await mkdir(source);
    for (let index = 0; index < sections; index++)
      await copyFile(join(root, "handwriting_recognition.one"), join(source, `ink-${index}.one`));
    const large = join(source, "large.one");
    await copyFile(join(root, "testOneNote2016.one"), large);
    const handle = await open(large, "r+");
    await handle.truncate(1024 * 1024 * 1024);
    await handle.close();
    // makecab is an independent compressor used only to produce this Windows stress input.
    execFileSync(
      "makecab.exe",
      [
        "/D",
        "CompressionType=LZX",
        "/D",
        "CompressionMemory=21",
        large,
        join(source, "large.onepkg"),
      ],
      { windowsHide: true, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }
    );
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
    ).toBeVisible({ timeout: 10 * 60_000 });
    const written = performance.now();
    await sample();
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
      expect(db.prepare("SELECT count(*) AS n FROM articles WHERE title='So good'").get()?.n).toBe(
        2
      );
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM content_import_origins WHERE importer_id='tau:onenote-file'"
          )
          .get()?.n
      ).toBe(count);
      expect(
        db
          .prepare("SELECT count(*) AS n FROM content_snapshots WHERE content LIKE '%tau-import-%'")
          .get()?.n
      ).toBe(0);
      phase = "undo";
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect
        .poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n, {
          timeout: 5 * 60_000,
        })
        .toBe(0);
      await sample();
      const output = resolve("output/import-scale");
      await mkdir(output, { recursive: true });
      const report = {
        sections,
        count,
        generatedFrom:
          "original ink sections replicated; real 2016 section with one-GiB uncommitted tail compressed independently by makecab",
        rendererHeapLimitMiB: heapLimit,
        sampledPeaks: peaks,
        scanSeconds: (scanned - start) / 1000,
        writeSeconds: (written - scanned) / 1000,
        undoSeconds: (performance.now() - written) / 1000,
      };
      await writeFile(
        join(output, `onenote-production-${count}.json`),
        JSON.stringify(report, null, 2)
      );
      console.log(JSON.stringify(report));
      expect(Math.max(...Object.values(peaks).map(peak => peak.mainMiB))).toBeLessThan(1536);
      expect(Math.max(...Object.values(peaks).map(peak => peak.rendererMiB))).toBeLessThan(1536);
    } finally {
      db.close();
    }
  } finally {
    if (timer) clearInterval(timer);
    await disposeSandbox(directory, running);
  }
});

import { expect, test, type ElectronApplication } from "@playwright/test";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ZipWriter, TextReader, configure } from "@zip.js/zip.js";
import { availablePort, createSandbox, disposeSandbox, launch } from "./content-production/harness";

const count = Number(process.env.TAU_IMPORT_SCALE_COUNT ?? 22_000);
const note = (n: number) => "note-" + String(n).padStart(5, "0");
const digest = async (path: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
};
async function fixture(dir: string, kind: string) {
  const vault = join(dir, "vault");
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  const zipPath = join(dir, "vault.zip");
  configure({ useWebWorkers: false });
  const zip =
    kind === "zip" ? new ZipWriter(Writable.toWeb(createWriteStream(zipPath))) : undefined;
  await zip?.add(".obsidian/config", new TextReader("{}"));
  const body = "Markdown paragraph. ".repeat(410);
  for (let i = 0; i < count; i++) {
    const path = note(i) + ".md";
    let text = note(i) + "\n\n" + body;
    if (i % 100 === 0 || i === count - 1)
      text += "\n\n[[" + note(i === count - 1 ? 0 : count - 1) + "]]";
    if (i === 0 || i === count - 1) text += "\n\n![[shared.wav]]";
    if (zip) await zip.add(path, new TextReader(text));
    else await writeFile(join(vault, path), text);
  }
  const asset = join(vault, "shared.wav");
  const size = 64 * 1024 * 1024,
    header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(size - 8, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(size - 44, 40);
  const audio = createWriteStream(asset);
  audio.write(header);
  for (let offset = 44; offset < size; offset += 65536)
    if (!audio.write(Buffer.alloc(Math.min(65536, size - offset)))) await once(audio, "drain");
  audio.end();
  await once(audio, "finish");
  await zip?.add(
    "shared.wav",
    Readable.toWeb(createReadStream(asset)) as ReadableStream<Uint8Array>
  );
  await zip?.close();
  return { path: zip ? zipPath : vault, asset };
}

test.skip(!process.env.TAU_IMPORT_SCALE, "显式执行大库压测");
for (const kind of ["folder", "zip"])
  test(kind + ` imports ${count} Obsidian notes`, async () => {
    test.setTimeout(30 * 60_000);
    const dir = await createSandbox("tau-batch-scale-");
    let running: ElectronApplication | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const input = await fixture(dir, kind);
      const { app, page } = await launch(
        dir,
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
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path],
        });
      }, input.path);
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      const rendererPid = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find(w => w.isVisible())!
          .webContents.getOSProcessId()
      );
      const memory = () =>
        app.evaluate(({ app }, pid) => {
          const metrics = app.getAppMetrics();
          return [
            metrics.find(m => m.type === "Browser")!.memory.workingSetSize / 1024,
            metrics.find(m => m.pid === pid)!.memory.workingSetSize / 1024,
          ];
        }, rendererPid);
      let phase = "scan";
      const peaks: Record<string, number[]> = {};
      const baseline = await memory();
      const sample = async () => {
        const key = phase;
        const reading = await memory();
        peaks[key] = reading.map((value, i) => Math.max(value, peaks[key]?.[i] ?? 0));
      };
      timer = setInterval(() => void sample().catch(() => {}), 500);
      const start = Date.now();
      await wizard
        .getByRole("button", {
          name: kind === "zip" ? "选择文件或 ZIP…" : "选择文件夹…",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByRole("button", {
          name: `导入 ${count.toLocaleString("zh-CN")} 篇`,
          exact: true,
        })
      ).toBeVisible({ timeout: 600_000 });
      const scanned = Date.now();
      console.log(
        "IMPORT_SCALE_SCAN",
        JSON.stringify({
          kind,
          count,
          scanSeconds: (scanned - start) / 1000,
          peaks,
        })
      );
      phase = "preview";
      const mounted = await wizard.getByRole("treeitem").count();
      expect(mounted).toBeGreaterThan(0);
      expect(mounted).toBeLessThan(100);
      await sample();
      phase = "write";
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard
        .getByRole("button", {
          name: `导入 ${count.toLocaleString("zh-CN")} 篇`,
        })
        .click();
      await expect(
        wizard.getByText(new RegExp(`^已导入 ${count.toLocaleString("zh-CN")} 篇到`))
      ).toBeVisible({
        timeout: 1200_000,
      });
      const expectedLinks = Math.ceil(count / 100) + (count % 100 === 1 ? 0 : 1);
      const facts = wizard.locator("dl");
      await expect(
        facts.locator("dt").filter({ hasText: "个附件" }).locator("..").locator("dd")
      ).toHaveText("1");
      await expect(
        facts.locator("dt").filter({ hasText: "处链接" }).locator("..").locator("dd")
      ).toHaveText(expectedLinks.toLocaleString("zh-CN"));
      await sample();
      const data = join(dir, "home/.editor");
      const sql = new DatabaseSync(join(data, "data.db"), { readOnly: true });
      try {
        expect(sql.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(count);
        const linking = Array.from({ length: Math.ceil(count / 100) }, (_, index) => index * 100);
        if (!linking.includes(count - 1)) linking.push(count - 1);
        for (const from of linking) {
          const to = from === count - 1 ? 0 : count - 1;
          const target = sql
            .prepare("SELECT id,content_id FROM articles WHERE title=?")
            .get(note(to));
          const source = sql
            .prepare(
              "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title=?"
            )
            .get(note(from));
          expect(String(source?.content)).toContain('"content-link"');
          expect(String(source?.content)).toContain('"refId":' + target!.id);
          expect(String(source?.content)).toContain('"contentId":' + target!.content_id);
        }
        expect(
          sql
            .prepare(
              "SELECT count(*) AS n FROM content_snapshots WHERE content LIKE '%tau-import-%'"
            )
            .get()?.n
        ).toBe(0);
      } finally {
        sql.close();
      }
      const assets = await readdir(join(data, "resources"));
      const copies = assets.filter(name => name.endsWith(".wav"));
      expect(copies).toHaveLength(1);
      const copy = join(data, "resources", copies[0]);
      expect((await stat(copy)).size).toBe(64 * 1024 * 1024);
      expect(await digest(copy)).toBe(await digest(input.asset));
      const report = {
        status: "passed",
        kind,
        count,
        heapLimitMiB: heapLimit,
        scanSeconds: (scanned - start) / 1000,
        remainingSeconds: (Date.now() - scanned) / 1000,
        baseline,
        peaks,
        mounted,
      };
      await mkdir("output/import-scale", { recursive: true });
      await writeFile(
        `output/import-scale/obsidian-${kind}-${count}.json`,
        JSON.stringify(report, null, 2)
      );
      console.log("IMPORT_SCALE_RESULT", JSON.stringify(report));
    } finally {
      clearInterval(timer);
      await disposeSandbox(dir, running);
    }
  });

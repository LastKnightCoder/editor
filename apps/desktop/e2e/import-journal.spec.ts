import { expect, test, type ElectronApplication } from "@playwright/test";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import AdmZip from "adm-zip";
import sharp from "sharp";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

for (const mode of ["folder", "zip"])
  test(`Journal ${mode} keeps upstream compatibility bodies and independently constructed media/link boundaries`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-journal-");
    let running: ElectronApplication | undefined;
    try {
      const source = join(directory, "Journal"),
        entries = join(source, "Entries"),
        resources = join(source, "Resources");
      await mkdir(entries, { recursive: true });
      await mkdir(resources);
      const root = resolve("src/importers/__tests__/fixtures/upstream/journal");
      for (const name of ["entry-with-assets.html", "entry-complex-metadata.html"])
        await copyFile(join(root, name), join(entries, name));
      // Original media is absent upstream; this is a valid constructed profile PNG and PCM audio, not a device photo.
      await sharp({
        create: { width: 3, height: 3, channels: 4, background: "#93a7b2" },
      })
        .png()
        .toFile(join(resources, "CONTACT1.png"));
      const wav = Buffer.alloc(60, 128);
      wav.write("RIFF");
      wav.writeUInt32LE(52, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(8000, 28);
      wav.writeUInt16LE(1, 32);
      wav.writeUInt16LE(8, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(16, 40);
      await writeFile(join(resources, "voice.wav"), wav);
      await writeFile(
        join(entries, "media.html"),
        '<div class="pageContainer"><div class="pageHeader">Sunday, 3 November 2024</div><div class="title">Media and references</div><div class="bodyText"><p class="p2"><b>:custom[字面] $$money$$</b> <a href="entry-with-assets.html">Connected</a></p><audio src="../Resources/voice.wav"></audio><p class="p3"><a href="entry-complex-metadata.html#body">Related entry</a></p></div></div>'
      );
      await writeFile(join(source, "index.html"), "<html><body>Journal export index</body></html>");
      const archive = join(directory, "journal.zip");
      if (mode === "zip") {
        const zip = new AdmZip();
        zip.addLocalFolder(source);
        zip.writeZip(archive);
      }
      const { app, page } = await launch(directory, await availablePort(), value => {
        running = value;
      });
      await app.evaluate(
        ({ dialog }, path) => {
          dialog.showOpenDialog = async () => ({
            canceled: false,
            filePaths: [path],
          });
        },
        mode === "zip" ? archive : source
      );
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      await wizard
        .getByRole("button", {
          name: mode === "zip" ? "选择文件或 ZIP…" : "选择文件夹…",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByRole("button", {
          name: "更改格式：" + "Apple Journal",
          exact: true,
        })
      ).toBeVisible({ timeout: 30_000 });
      await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
        timeout: 30_000,
      });
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: "导入 3 篇", exact: true }).click();
      await expect(wizard.getByText(/^已导入 3 篇到/)).toBeVisible({
        timeout: 60_000,
      });
      const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        const rows = db
          .prepare(
            "SELECT a.title,c.content,o.importer_id,o.created_at,o.properties FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
          )
          .all();
        expect(rows).toHaveLength(3);
        expect(
          rows.every(row => row.importer_id === "tau:apple-journal" && row.created_at === null)
        ).toBe(true);
        const connected = rows.find(row => row.title === "Youve Connected"),
          complex = rows.find(row => row.title === "Complex Metadata Entry"),
          media = rows.find(row => row.title === "Media and references");
        if (!connected || !complex || !media) throw new Error("Missing Journal source body");
        expect(JSON.parse(String(connected.properties)).date).toBe("2024-11-03");
        expect(String(complex.content)).toContain("Entry body text.");
        expect(String(complex.content)).toContain("Bohemian Rhapsody");
        const body = JSON.parse(String(media.content));
        expect(nodes(body, "content-link")).toHaveLength(2);
        expect(nodes(body, "audio").every(audio => String(audio.src).startsWith("~/"))).toBe(true);
        expect(nodes(body, "audio")).toHaveLength(1);
        expect(
          nodes(body, "formatted").some(
            node => node.text === ":custom[字面] $$money$$" && node.bold === true
          )
        ).toBe(true);
        expect(String(connected.content)).toContain("缺失附件：IMG1.heic");
        expect(JSON.stringify(rows).includes("tau-import-")).toBe(false);
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
        await expect.poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      await disposeSandbox(directory, running);
    }
  });

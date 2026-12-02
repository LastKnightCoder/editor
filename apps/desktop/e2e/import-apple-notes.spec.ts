import { expect, test, type ElectronApplication } from "@playwright/test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import AdmZip from "adm-zip";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";
import { createAppleFixture } from "../src-electron/main/importers/apple-notes/__tests__/fixture";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

for (const mode of ["folder", "zip", "database-with-wal"])
  test(`Apple Notes ${mode} imports constructed Core Data with original public blobs and independent media, then undo`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-apple-");
    let running: ElectronApplication | undefined;
    let source: Awaited<ReturnType<typeof createAppleFixture>> | undefined;
    try {
      const root = join(directory, "backup");
      source = await createAppleFixture(root, {
        public: true,
        wal: mode === "database-with-wal",
      });
      const archive = join(directory, "notes.zip");
      if (mode === "zip") {
        const zip = new AdmZip();
        zip.addLocalFolder(root);
        zip.writeZip(archive);
      }
      const selected = mode === "zip" ? archive : mode === "folder" ? root : source.file;
      const { app, page } = await launch(directory, await availablePort(), value => {
        running = value;
      });
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path],
        });
      }, selected);
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      await wizard
        .getByRole("button", {
          name:
            mode === "zip"
              ? "选择文件或 ZIP…"
              : mode === "folder"
                ? "选择文件夹…"
                : "选择文件或 ZIP…",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByRole("button", {
          name: "更改格式：" + "Apple Notes 备份",
          exact: true,
        })
      ).toBeVisible({ timeout: 30_000 });
      await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
        timeout: 30_000,
      });
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: "导入 13 篇", exact: true }).click();
      await expect(wizard.getByText(/^已导入 13 篇到/)).toBeVisible({
        timeout: 60_000,
      });
      const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        const rows = db
          .prepare(
            "SELECT a.id,a.title,c.content,o.importer_id,o.created_at,o.properties FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
          )
          .all();
        expect(rows).toHaveLength(13);
        expect(rows.every(row => row.importer_id === "tau:apple-notes")).toBe(true);
        const a = rows.find(row => row.title === "Note A"),
          b = rows.find(row => row.title === "Note B");
        if (!a || !b) throw new Error("Missing valid source notes");
        expect(a.created_at).toBe(1678307200000);
        expect(JSON.parse(String(a.properties)).pinned).toBe(true);
        const body = JSON.parse(String(a.content)),
          links = nodes(body, "content-link");
        expect(links.filter(link => link.refId === b.id)).toHaveLength(2);
        expect(nodes(body, "check-list-item").map(item => item.checked)).toEqual([false, true]);
        expect(nodes(body, "table")).toHaveLength(1);
        const images = nodes(body, "image"),
          files = nodes(body, "file-attachment");
        expect(images).toHaveLength(3);
        expect(images.every(image => String(image.url).startsWith("~/"))).toBe(true);
        expect(files).toHaveLength(1);
        expect(files[0].isLocal).toBe(false);
        expect(String(files[0].filePath).startsWith("~/")).toBe(true);
        expect(
          nodes(body, "formatted").some(
            leaf =>
              leaf.text === "**literal** :note[x] $$money$$" &&
              leaf.bold &&
              leaf.italic &&
              leaf.underline
          )
        ).toBe(true);
        expect(JSON.stringify(rows).includes("tau-import-")).toBe(false);
        expect(
          rows.some(row =>
            ["Locked", "Trash", "Deleted", "Cloud only", "Malformed"].includes(String(row.title))
          )
        ).toBe(false);
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
        await expect.poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
        expect(db.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      source?.close();
      await disposeSandbox(directory, running);
    }
  });

import { expect, test, type ElectronApplication } from "@playwright/test";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

test("OneNote real desktop sections import through the worker with Word bytes and generated ink, then undo", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-onenote-");
  let running: ElectronApplication | undefined;
  try {
    const root = resolve("src/importers/__tests__/fixtures/upstream/onenote"),
      selected = [
        "testOneNote2016.one",
        "testOneNoteEmbeddedWordDoc.one",
        "handwriting_recognition.one",
        "testOneNoteFromOffice365.one",
      ].map(file => join(root, file));
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: paths,
      });
    }, selected);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog");
    await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(
      wizard.getByRole("button", {
        name: "更改格式：" + "OneNote 离线",
        exact: true,
      })
    ).toBeVisible({ timeout: 30000 });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 4 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 4 篇到/)).toBeVisible({
      timeout: 60000,
    });
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      const rows = db
        .prepare(
          "SELECT a.title,c.content,o.importer_id FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
        )
        .all();
      expect(rows.map(row => row.title).sort()).toEqual([
        "Embedded doc sheet",
        "So good",
        "Test Page",
        "Test Page",
      ]);
      expect(rows.every(row => row.importer_id === "tau:onenote-file")).toBe(true);
      const bodies = rows.map(row => JSON.parse(String(row.content))),
        files = bodies.flatMap(body => nodes(body, "file-attachment")),
        images = bodies.flatMap(body => nodes(body, "image"));
      expect(files).toHaveLength(1);
      expect(String(files[0].fileName)).toContain(".docx");
      expect(files[0].isLocal).toBe(false);
      expect(images.some(image => String(image.url).endsWith(".svg"))).toBe(true);
      expect(
        [...files.map(file => file.filePath), ...images.map(image => image.url)].every(url =>
          String(url).startsWith("~/")
        )
      ).toBe(true);
      expect(JSON.stringify(bodies).includes("tau-import-")).toBe(false);
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect.poll(() => db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

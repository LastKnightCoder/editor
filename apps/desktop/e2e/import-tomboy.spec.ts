import { expect, test, type ElectronApplication } from "@playwright/test";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test("Tomboy original XML corpus preserves editable formatting, literal text, source dates and note links", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-tomboy-");
  let running: ElectronApplication | undefined;
  try {
    const selected = resolve("src/importers/__tests__/fixtures/upstream/tomboy");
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
    await wizard.getByRole("button", { name: "选择文件夹…", exact: true }).click();
    await expect(
      wizard.getByRole("button", {
        name: "更改格式：" + "Tomboy / Gnote",
        exact: true,
      })
    ).toBeVisible({ timeout: 30_000 });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 12 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 12 篇到/)).toBeVisible({
      timeout: 60_000,
    });
    const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      const rows = database
        .prepare(
          "SELECT a.title,c.content,o.importer_id,o.created_at FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
        )
        .all();
      expect(rows).toHaveLength(12);
      expect(rows.every(row => row.importer_id === "tau:tomboy")).toBe(true);
      expect(rows.find(row => row.title === "Unerlaubte Zeichen")?.created_at).toBe(
        Date.UTC(2025, 8, 10, 21, 11, 41, 964)
      );
      expect(String(rows.find(row => row.title === "Unerlaubte Zeichen")?.content)).toContain(
        "**schreiben**"
      );
      expect(String(rows.find(row => row.title === "Notiz mit internem Link")?.content)).toContain(
        '"content-link"'
      );
      expect(String(rows.find(row => row.title === "Aufzählung")?.content)).toContain(
        '"bulleted-list"'
      );
      expect(String(rows.find(row => row.title === "Überschriften")?.content)).toContain(
        '"header"'
      );
      expect(rows.some(row => row.title === "Böse Zeichen im Titel #1")).toBe(true);
      expect(JSON.stringify(rows)).not.toContain("tau-import-");
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect
        .poll(() => database.prepare("SELECT count(*) AS n FROM articles").get()?.n)
        .toBe(0);
      expect(database.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(0);
    } finally {
      database.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

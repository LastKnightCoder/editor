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

test("Roam real graphs preserve source identities, editable tables, tasks, code and internal references then undo", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-roam-");
  let running: ElectronApplication | undefined;
  try {
    const root = resolve("src/importers/__tests__/fixtures/upstream/roam");
    const selected = ["help-graph-excerpt.json", "small-test-graph.json", "shapes.json"].map(name =>
      join(root, name)
    );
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
        name: "更改格式：" + "Roam Research",
        exact: true,
      })
    ).toBeVisible({ timeout: 30_000 });
    await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
      timeout: 30_000,
    });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 30 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 30 篇到/)).toBeVisible({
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
      expect(rows).toHaveLength(30);
      expect(rows.every(row => row.importer_id === "tau:roam-json")).toBe(true);
      const byTitle = (title: string) => {
        const row = rows.find(row => row.title === title);
        if (!row) throw new Error(`Missing source page: ${title}`);
        return JSON.parse(String(row.content));
      };
      const references = byTitle("References"),
        sapiens = rows.find(row => row.title === "Sapiens")!;
      expect(
        nodes(references, "content-link").some(
          link => link.refId === sapiens.id && link.contentTitle === "Sapiens"
        )
      ).toBe(true);
      expect(nodes(references, "check-list-item").some(item => item.checked === false)).toBe(true);
      expect(nodes(byTitle("Tables"), "table").length).toBeGreaterThanOrEqual(3);
      expect(JSON.stringify(byTitle("Source"))).toContain("const two = 2;");
      expect(JSON.stringify(byTitle("Queries"))).toContain(
        "{{query: {and: [[Sapiens]] [[Dune]]}}}"
      );
      expect(sapiens.created_at).toBe(1600000000000);
      expect(JSON.parse(String(sapiens.properties)).attributes).toMatchObject({
        Status: "read",
      });
      expect(JSON.stringify(rows).includes("tau-import-")).toBe(false);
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

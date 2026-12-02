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

for (const target of ["article", "card"] as const)
  test(`Notion original nested ZIP imports complete rich bodies, task identities, encoded resources and links into ${target}`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-notion-html-");
    let running: ElectronApplication | undefined;
    try {
      const selected = resolve("src/importers/__tests__/fixtures/upstream/notion-testspace.zip");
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
      await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
      await expect(
        wizard.getByRole("button", {
          name: "更改格式：" + "Notion HTML",
          exact: true,
        })
      ).toBeVisible({ timeout: 30000 });
      await wizard.getByRole("radio", { name: target === "article" ? /^文章/ : /^卡片/ }).check();
      await wizard
        .getByRole("button", {
          name: target === "article" ? "导入 4 篇" : "导入 4 张",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByText(target === "article" ? /^已导入 4 篇到/ : /^已导入 4 张到/)
      ).toBeVisible({ timeout: 60000 });
      const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        const table = target === "article" ? "articles" : "cards";
        const rows = database
          .prepare(
            `SELECT a.content_id,c.content,o.properties FROM ${table} a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id WHERE o.importer_id='tau:notion-html'`
          )
          .all();
        expect(rows).toHaveLength(4);
        const bodies = rows.map(row => JSON.parse(String(row.content)));
        if (target === "card") {
          expect(bodies.every(body => body[0]?.type === "header")).toBe(true);
          expect(
            bodies
              .map(body =>
                body[0].children.map((node: { text?: string }) => node.text ?? "").join("")
              )
              .sort()
          ).toEqual([
            "Attachment Tests",
            "Block Reference",
            "Formatting Tests",
            "Notion-Testspace",
          ]);
        }
        expect(bodies.flatMap(body => nodes(body, "file-attachment"))).toHaveLength(5);
        expect(
          bodies
            .flatMap(body => nodes(body, "file-attachment"))
            .every(node => String(node.filePath).startsWith("~/") && node.isLocal === false)
        ).toBe(true);
        expect(bodies.flatMap(body => nodes(body, "content-link")).length).toBeGreaterThan(2);
        expect(
          bodies
            .flatMap(body => nodes(body, "block-math"))
            .some(node => String(node.tex).includes("cases"))
        ).toBe(true);
        expect(bodies.flatMap(body => nodes(body, "callout")).length).toBeGreaterThan(8);
        expect(database.prepare("SELECT task_id FROM document_task_identities").all()).toHaveLength(
          1
        );
        expect(
          database.prepare("SELECT reason FROM document_task_projection_errors").all()
        ).toEqual([]);
        expect(JSON.stringify(bodies).includes("tau-import-")).toBe(false);
        expect(JSON.stringify(bodies).includes("TAUIMPORT")).toBe(false);
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
        await expect
          .poll(() => database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n)
          .toBe(0);
        expect(database.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(
          0
        );
      } finally {
        database.close();
      }
    } finally {
      await disposeSandbox(directory, running);
    }
  });

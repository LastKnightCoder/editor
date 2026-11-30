import { expect, test, type ElectronApplication } from "@playwright/test";
import { join, resolve } from "node:path";
import { cp } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import {
  createSandbox,
  availablePort,
  launch,
  disposeSandbox,
  invoke,
} from "./content-production/harness";

const archive = process.env.TAU_IMPORT_PLUGIN_ARTIFACT;
test.skip(!archive, "先运行包外作者验证并指定 TAU_IMPORT_PLUGIN_ARTIFACT");
test("an independently packaged importer uses host preview, links, resources and undo after disable", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-plugin-");
  let running: ElectronApplication | undefined;
  try {
    const input = join(directory, "notes.taujsonl");
    await cp(
      resolve("../../plugins/tau-plugin-template/examples/importer-fixture.taujsonl"),
      input
    );
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const choose = (path: string) =>
      app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [path],
        });
      }, path);
    await choose(archive!);
    await invoke(page, "plugin-local:stage-zip");
    await invoke(page, "plugin-local:set-enabled", "example.external-counter", true);
    const open = async () => {
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      return page.getByRole("dialog");
    };
    const wizard = await open();
    await choose(input);
    await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(wizard.getByText("个人 JSONL 笔记", { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(wizard.getByRole("treeitem").filter({ hasText: "研究" }).first()).toBeVisible();
    await invoke(page, "plugin-local:set-enabled", "example.external-counter", false);
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 2 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 2 篇到/)).toBeVisible({
      timeout: 60_000,
    });
    const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      const rows = database
        .prepare(
          "SELECT a.id,a.title,a.tags,c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id ORDER BY a.title"
        )
        .all();
      expect(rows.map(row => row.title)).toEqual(["第一篇", "第二篇"]);
      for (const row of rows) {
        expect(String(row.content)).toContain('"content-link"');
        expect(String(row.content)).toContain(
          '"refId":' + rows.find(other => other.id !== row.id)!.id
        );
        expect(String(row.content)).not.toContain("tau-import-");
        expect(String(row.tags)).toContain("研究");
      }
      expect(String(rows[0].content)).toContain("~/");
    } finally {
      database.close();
    }
    await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
    await page.getByRole("button", { name: "撤销导入", exact: true }).click();
    await expect(wizard).not.toBeVisible();
    const after = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(after.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
    } finally {
      after.close();
    }
    const disabled = await open();
    await disabled.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(disabled.getByRole("alert")).toContainText("没有可用的导入器");
  } finally {
    await disposeSandbox(directory, running);
  }
});

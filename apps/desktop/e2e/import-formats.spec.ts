import { expect, test, type ElectronApplication } from "@playwright/test";
import { join, resolve } from "node:path";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import AdmZip from "adm-zip";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test("production import converts ENEX, HTML, TextPack, TXT and CSV, then undoes only the selected batch", async () => {
  test.setTimeout(240_000);
  const directory = await createSandbox("tau-import-formats-");
  let running: ElectronApplication | undefined;
  try {
    const inputDirectory = join(directory, "sources");
    await mkdir(inputDirectory);
    const plain = join(inputDirectory, "文字.txt"),
      csv = join(inputDirectory, "表格.csv");
    await writeFile(plain, "# 这是字面文字\n* 不转换成列表🙂");
    await writeFile(csv, '姓名,备注\r\n甲,"多行\n备注"\r\n乙,"含""引号"""');
    const upstream = resolve("src/importers/__tests__/fixtures/upstream");
    const imageA = Buffer.from(
      (await readFile(join(upstream, "image-size.enex"), "utf8"))
        .match(/<data[^>]*>([\s\S]*?)<\/data>/)![1]
        .replace(/\s/g, ""),
      "base64"
    );
    const imageB = new AdmZip(join(upstream, "example.textpack")).readFile(
      "Textbundle Example.textbundle/assets/textbundle.png"
    );
    if (!imageB) throw new Error("TextPack fixture has no image");
    const multiple: string[] = [];
    for (const [name, image] of [
      ["甲", imageA],
      ["乙", imageB],
    ] as const) {
      const folder = join(inputDirectory, name);
      await mkdir(folder);
      const path = join(folder, "same.html");
      multiple.push(path);
      await writeFile(path, `<title>多选${name}</title><p>${name}的正文</p><img src="same.png">`);
      await writeFile(join(folder, "same.png"), image);
    }
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const openWizard = async (path: string | string[]) => {
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: Array.isArray(path) ? path : [path],
        });
      }, path);
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
      await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
        timeout: 30_000,
      });
      return wizard;
    };
    for (const path of [
      join(upstream, "image-size.enex"),
      join(upstream, "tables.html"),
      join(upstream, "example.textpack"),
      join(upstream, "test-file-with-many-dots.enex"),
      plain,
      csv,
      multiple,
    ]) {
      const wizard = await openWizard(path);
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: /^导入 / }).click();
      if (path === csv) {
        await wizard.getByRole("button", { name: "查看数据库", exact: true }).click();
        await expect(page.locator('[data-page-key="databases"][data-page-active]')).toBeVisible();
      } else {
        await expect(wizard.getByText(/^已导入 \d+ 篇到/)).toBeVisible({ timeout: 60_000 });
        await wizard.getByText("关闭", { exact: true }).click();
      }
    }
    const databasePath = join(directory, "home/.editor/data.db");
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(database.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(7);
      const plainBody = database
        .prepare(
          "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title='文字'"
        )
        .get();
      expect(String(plainBody?.content)).toContain("# 这是字面文字");
      expect(String(plainBody?.content)).not.toContain('"header"');
      const imageBody = database
        .prepare(
          "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title='One image placed at several sizes'"
        )
        .get();
      expect(String(imageBody?.content)).toContain("~/");
      expect(String(imageBody?.content)).not.toContain("tau-import-");
      const table = database
        .prepare(
          "SELECT t.rows FROM data_tables t JOIN database_item i ON i.data_table_id=t.id WHERE i.title='表格'"
        )
        .get();
      const rows: unknown[] = JSON.parse(String(table?.rows));
      expect(rows).toHaveLength(2);
    } finally {
      database.close();
    }
    await page.getByRole("button", { name: "文章", exact: true }).click();
    await page.getByText("文字", { exact: true }).click();
    const editor = page.locator(
      '[data-page-key="article-detail"][data-page-active] [data-slate-editor="true"]'
    );
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await editor.click();
    await editor.press("Control+End");
    await page.keyboard.insertText("已编辑校验");
    await expect
      .poll(() => {
        const saved = new DatabaseSync(databasePath, { readOnly: true });
        try {
          return String(
            saved
              .prepare(
                "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title='文字'"
              )
              .get()?.content
          );
        } finally {
          saved.close();
        }
      })
      .toContain("已编辑校验");
    // Reopen a real batch and undo from its result, keeping earlier imports intact.
    const wizard = await openWizard(plain);
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: /^导入 / }).click();
    await expect(wizard.getByText(/^已导入 1 篇到/)).toBeVisible();
    await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
    await page.getByRole("button", { name: "撤销导入", exact: true }).click();
    await expect(wizard).not.toBeVisible();
    const after = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(after.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(7);
    } finally {
      after.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

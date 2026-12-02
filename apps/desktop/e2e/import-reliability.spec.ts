import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

async function preview(app: ElectronApplication, page: Page, path: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, path);
  await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
  await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
  await page.getByText("导入笔记…", { exact: true }).click();
  const wizard = page.getByRole("dialog");
  await wizard.getByRole("button", { name: "选择文件夹…", exact: true }).click();
  await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
    timeout: 30_000,
  });
  return wizard;
}

test("a project committed before the first document fails remains visible and undoable", async () => {
  const directory = await createSandbox("tau-import-first-write-failure-");
  let running: ElectronApplication | undefined;
  try {
    const source = join(directory, "source");
    await mkdir(source);
    await writeFile(join(source, "first.txt"), "This source must remain retryable.");
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    await preview(app, page, source);
    const wizard = page.getByRole("dialog", { name: "导入笔记", exact: true });
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("content-import:create");
      ipcMain.handle("content-import:create", () => {
        throw new Error("Isolated first-document write failure");
      });
    });
    await wizard.getByRole("button", { name: "导入 1 篇", exact: true }).click();
    await expect(wizard.getByRole("button", { name: "撤销这次导入", exact: true })).toBeEnabled();
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM project").get()?.n).toBe(1);
      expect(db.prepare("SELECT count(*) AS n FROM project_item").get()?.n).toBe(0);
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect(wizard).not.toBeVisible();
      expect(db.prepare("SELECT count(*) AS n FROM project").get()?.n).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

test("cancel retains exactly the committed documents and a partial undo can be retried", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-cancel-");
  let running: ElectronApplication | undefined;
  let db: DatabaseSync | undefined;
  try {
    const source = join(directory, "notes");
    await mkdir(source);
    for (let index = 0; index < 400; index++)
      await writeFile(
        join(source, `${index}.md`),
        `# 笔记 ${index}\n\n` + "复杂正文🙂 ".repeat(300)
      );
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const wizard = await preview(app, page, source);
    db = new DatabaseSync(join(directory, "home/.editor/data.db"));
    const count = () => Number(db!.prepare("SELECT count(*) AS n FROM articles").get()?.n);
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 400 篇", exact: true }).click();
    await expect.poll(count).toBeGreaterThan(0);
    await wizard.getByRole("button", { name: "停止", exact: true }).click();
    // 停止需要确认；确认框不会删除已导入的内容
    await page.getByRole("button", { name: "停止导入", exact: true }).click();
    await expect(wizard.getByText(/^已停止，导入了/)).toBeVisible();
    const committed = count();
    expect(committed).toBeGreaterThan(0);
    expect(committed).toBeLessThan(400);
    await expect(
      wizard.getByText(`已停止，导入了 ${committed} / 400 篇`, { exact: true })
    ).toBeVisible();
    const ledger = new DatabaseSync(join(directory, "home/.editor/import-history.sqlite"), {
      readOnly: true,
    });
    try {
      expect(ledger.prepare("SELECT count(*) AS n FROM receipts").get()?.n).toBe(committed);
    } finally {
      ledger.close();
    }
    const keep = Number(db.prepare("SELECT min(id) AS id FROM articles").get()?.id);
    db.exec(
      `CREATE TRIGGER reject_one_import_undo BEFORE DELETE ON articles WHEN OLD.id=${keep} BEGIN SELECT RAISE(ABORT,'retry selected object'); END;`
    );
    await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
    await page.getByRole("button", { name: "撤销导入", exact: true }).click();
    await expect.poll(count).toBe(1);
    await expect(wizard.getByText("还有 1 项没删掉", { exact: true })).toBeVisible();
    db.exec("DROP TRIGGER reject_one_import_undo");
    // 剩余项已确认过影响，再次撤销不再弹确认
    await wizard.getByRole("button", { name: "再次撤销 1 项", exact: true }).click();
    await expect(wizard).not.toBeVisible();
    expect(count()).toBe(0);
  } finally {
    db?.close();
    await disposeSandbox(directory, running);
  }
});

test("a resource changed after preview is reported and never silently copied", async () => {
  test.setTimeout(120_000);
  const directory = await createSandbox("tau-import-source-change-");
  let running: ElectronApplication | undefined;
  try {
    const source = join(directory, "notes");
    await mkdir(source);
    await writeFile(join(source, "a.md"), "正文\n\n![图](image.png)");
    const image = join(source, "image.png");
    await writeFile(image, Buffer.from([1, 2, 3]));
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const wizard = await preview(app, page, source);
    await writeFile(image, Buffer.from([4, 5, 6, 7]));
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 1 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 1 篇到/)).toBeVisible();
    await expect(wizard.getByText(/来源资源已变化/)).toBeVisible();
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(
        String(db.prepare("SELECT content FROM content_snapshots").get()?.content)
      ).not.toContain("~/resources/");
    } finally {
      db.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

test("a history summary storage failure preserves committed counts and allows immediate undo", async () => {
  test.setTimeout(120_000);
  const directory = await createSandbox("tau-import-history-quota-");
  let running: ElectronApplication | undefined;
  try {
    const source = join(directory, "notes");
    await mkdir(source);
    await writeFile(join(source, "one.md"), "不能丢失的正文");
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const wizard = await preview(app, page, source);
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "tau-import-history")
          throw new DOMException("storage full", "QuotaExceededError");
        return save.call(this, key, value);
      };
    });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 1 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 1 篇到/)).toBeVisible();
    await expect(wizard.getByText(/本机导入记录没有保存成功/)).toBeVisible();
    const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(database.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(1);
      expect(
        String(database.prepare("SELECT content FROM content_snapshots").get()?.content)
      ).toContain("不能丢失的正文");
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect(wizard).not.toBeVisible();
      expect(database.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
    } finally {
      database.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

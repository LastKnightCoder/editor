import { expect, test, type ElectronApplication } from "@playwright/test";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import AdmZip from "adm-zip";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

for (const mode of ["files", "folder", "zip"])
  test(`Samsung original ${mode} imports preserve native formatting, seven images and ink then undo`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-samsung-");
    let running: ElectronApplication | undefined;
    try {
      const root = resolve("src/importers/__tests__/fixtures/upstream/samsung"),
        source = join(directory, "source");
      await mkdir(source);
      const names = [
        "01-basic-formatting.sdocx",
        "02-shapes-and-dot-calibration.sdocx",
        "03-image-placement.sdocx",
        "04-marker4-highlighter.sdocx",
      ];
      for (const name of names) await copyFile(join(root, name), join(source, name));
      const zipPath = join(directory, "samsung.zip");
      if (mode === "zip") {
        const zip = new AdmZip();
        for (const name of names) zip.addLocalFile(join(source, name));
        zip.writeZip(zipPath);
      }
      const selected =
        mode === "files"
          ? names.map(name => join(source, name))
          : [mode === "zip" ? zipPath : source];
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
      await wizard
        .getByRole("button", {
          name:
            mode === "files"
              ? "选择文件或 ZIP…"
              : mode === "zip"
                ? "选择文件或 ZIP…"
                : "选择文件夹…",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByRole("button", {
          name: "更改格式：" + "Samsung Notes",
          exact: true,
        })
      ).toBeVisible({ timeout: 30_000 });
      await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
        timeout: 30_000,
      });
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: "导入 4 篇", exact: true }).click();
      await expect(wizard.getByText(/^已导入 4 篇到/)).toBeVisible({
        timeout: 60_000,
      });
      const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        const rows = db
          .prepare(
            "SELECT c.content,o.importer_id FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
          )
          .all();
        expect(rows).toHaveLength(4);
        expect(rows.every(row => row.importer_id === "tau:samsung-notes")).toBe(true);
        const content = rows.map(row => JSON.parse(String(row.content)));
        expect(content.flatMap(body => nodes(body, "table"))).toHaveLength(1);
        expect(content.flatMap(body => nodes(body, "code-block"))).toHaveLength(1);
        const images = content.flatMap(body => nodes(body, "inline-image"));
        expect(images).toHaveLength(7);
        expect(images.every(image => String(image.url).startsWith("~/"))).toBe(true);
        expect(
          content
            .flatMap(body => nodes(body, "image"))
            .filter(image => String(image.url).endsWith(".svg")).length
        ).toBeGreaterThanOrEqual(2);
        expect(
          content.flatMap(body => nodes(body, "formatted")).some(leaf => leaf.underline === true)
        ).toBe(true);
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

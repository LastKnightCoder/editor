import { expect, test, type ElectronApplication } from "@playwright/test";
import { cp, mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import AdmZip from "adm-zip";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

for (const kind of ["folder", "zip", "files"] as const)
  test(`Keep ${kind} imports authentic rich notes, source metadata and resources then undoes atomically`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-keep-");
    let running: ElectronApplication | undefined;
    try {
      const upstream = resolve("src/importers/__tests__/fixtures/upstream");
      const source = join(directory, "Takeout", "Keep");
      await mkdir(source, { recursive: true });
      for (const name of [
        "Rich text note",
        "Rich checklist note",
        "Labelled note",
        "Image, label, and body text note",
        "Archived note",
        "Deleted note",
      ])
        await cp(join(upstream, "keep/notes", `${name}.json`), join(source, `${name}.json`));
      await cp(join(upstream, "keep/broken-json-note.json"), join(source, "broken.json"));
      const enex = await readFile(join(upstream, "image-size.enex"), "utf8");
      const image = enex.match(/<data[^>]*>([\s\S]*?)<\/data>/)?.[1];
      if (!image) throw new Error("Missing licensed image fixture");
      await writeFile(
        join(source, "1690514572032.76900194.png"),
        Buffer.from(image.replace(/\s/g, ""), "base64")
      );
      let selected: string | string[] = source;
      if (kind === "files")
        selected = (await readdir(source))
          .filter(name => name.endsWith(".json"))
          .map(name => join(source, name));
      if (kind === "zip") {
        const zip = new AdmZip();
        for (const name of await readdir(source))
          zip.addFile(`Takeout/Keep/${name}`, await readFile(join(source, name)));
        selected = join(directory, "takeout.zip");
        zip.writeZip(selected);
      }
      const { app, page } = await launch(directory, await availablePort(), value => {
        running = value;
      });
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: Array.isArray(path) ? path : [path],
        });
      }, selected);
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      await wizard
        .getByRole("button", {
          name:
            kind === "zip"
              ? "选择文件或 ZIP…"
              : kind === "files"
                ? "选择文件或 ZIP…"
                : "选择文件夹…",
          exact: true,
        })
        .click();
      await expect(
        wizard.getByRole("button", {
          name: "更改格式：" + "Google Keep",
          exact: true,
        })
      ).toBeVisible({ timeout: 30_000 });
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: "导入 5 篇", exact: true }).click();
      await expect(wizard.getByText(/^已导入 5 篇到/)).toBeVisible({
        timeout: 60_000,
      });
      const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        expect(database.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(5);
        expect(database.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(
          5
        );
        const rich = database
          .prepare(
            "SELECT c.content,o.created_at,o.updated_at,o.importer_id FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id WHERE a.title='Rich text note'"
          )
          .get();
        expect(rich?.created_at).toBe(1763069900000);
        expect(rich?.updated_at).toBe(1763069966429);
        expect(rich?.importer_id).toBe("tau:google-keep");
        expect(String(rich?.content)).toContain('"header"');
        expect(String(rich?.content)).toContain('"underline"');
        const tasks = database
          .prepare(
            "SELECT i.task_id FROM articles a JOIN document_task_identities i ON i.content_id=a.content_id WHERE a.title='Rich checklist note'"
          )
          .all();
        expect(tasks).toHaveLength(2);
        expect(
          database.prepare("SELECT reason FROM document_task_projection_errors").all()
        ).toEqual([]);
        const attachment = database
          .prepare(
            "SELECT c.content FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title='Image, label, and body text note'"
          )
          .get();
        expect(String(attachment?.content)).toContain("~/");
        expect(String(attachment?.content)).not.toContain("tau-import-");
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
        await expect(
          page.getByRole("dialog", { name: "撤销这次导入？", exact: true })
        ).not.toBeVisible();
        await expect
          .poll(() => database.prepare("SELECT count(*) AS n FROM articles").get()?.n)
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

test("internal link backfill preserves the checklist identities committed at creation", async () => {
  test.setTimeout(120_000);
  const directory = await createSandbox("tau-import-task-link-");
  let running: ElectronApplication | undefined;
  try {
    const source = join(directory, "notes");
    await mkdir(source);
    await writeFile(join(source, "a.md"), "- [ ] Follow [target](b.md)\n");
    await writeFile(join(source, "b.md"), "Target body");
    const { app, page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [path],
      });
    }, source);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog");
    await wizard.getByRole("button", { name: "选择文件夹…", exact: true }).click();
    await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
      timeout: 30_000,
    });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 2 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 2 篇到/)).toBeVisible();
    const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      const row = database
        .prepare(
          "SELECT c.content,a.content_id FROM articles a JOIN content_snapshots c ON c.id=a.content_id WHERE a.title='a'"
        )
        .get();
      expect(String(row?.content)).toContain('"content-link"');
      expect(
        database
          .prepare("SELECT task_id FROM document_task_identities WHERE content_id=?")
          .all(row?.content_id)
      ).toHaveLength(1);
      expect(database.prepare("SELECT reason FROM document_task_projection_errors").all()).toEqual(
        []
      );
    } finally {
      database.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

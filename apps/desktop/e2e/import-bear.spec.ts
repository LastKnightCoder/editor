import { expect, test, type ElectronApplication } from "@playwright/test";
import { join, resolve } from "node:path";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

for (const fixture of ["backup-2.bear2bk", "markdown-samples.bear2bk"])
  test(`Bear ${fixture} creates editable bodies, source metadata and durable resources then undoes`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox("tau-import-bear-");
    let running: ElectronApplication | undefined;
    try {
      const selected = resolve("src/importers/__tests__/fixtures/upstream/bear", fixture);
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
          name: "更改格式：" + "Bear",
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
        const rows = database
          .prepare(
            "SELECT a.title,c.content,o.importer_id,o.properties FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
          )
          .all();
        expect(rows).toHaveLength(5);
        expect(rows.every(row => row.importer_id === "tau:bear")).toBe(true);
        const bodies = rows.map(row => JSON.parse(String(row.content)));
        const images = bodies.flatMap(body => [
          ...nodes(body, "image"),
          ...nodes(body, "inline-image"),
        ]);
        expect(images.length).toBeGreaterThan(1);
        expect(
          images.every(node => typeof node.url === "string" && node.url.startsWith("~/"))
        ).toBe(true);
        expect(JSON.stringify(bodies)).not.toContain("tau-import-");
        expect(
          rows.every(row => typeof JSON.parse(String(row.properties)).uniqueIdentifier === "string")
        ).toBe(true);
        if (fixture.startsWith("markdown")) {
          expect(bodies.flatMap(body => nodes(body, "table"))).toHaveLength(2);
          expect(bodies.flatMap(body => nodes(body, "content-link")).length).toBeGreaterThan(0);
          expect(bodies.flatMap(body => nodes(body, "underline")).length).toBeGreaterThan(0);
        } else
          expect(
            rows.some(row => row.title === "Encrypted File" || row.title === "Trashed file")
          ).toBe(false);
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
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

test("Bear Application Data uses the production SQLite source stream and preserves duplicate-named attachments", async () => {
  test.setTimeout(180_000);
  const directory = await createSandbox("tau-import-bear-db-");
  let running: ElectronApplication | undefined;
  try {
    // This is a canonical Core Data fixture, with actual licensed image bytes; no device export is claimed.
    const source = join(directory, "bear-source"),
      application = join(source, "Application Data");
    await mkdir(application, { recursive: true });
    const input = new DatabaseSync(join(application, "database.sqlite"));
    input.exec(`CREATE TABLE ZSFNOTE(Z_PK INTEGER PRIMARY KEY,ZUNIQUEIDENTIFIER TEXT,ZTITLE TEXT,ZTEXT TEXT,ZCREATIONDATE REAL,ZMODIFICATIONDATE REAL,ZARCHIVED INTEGER,ZARCHIVEDDATE REAL,ZTRASHED INTEGER,ZTRASHEDDATE REAL,ZENCRYPTED INTEGER,ZPERMANENTLYDELETED INTEGER);
      CREATE TABLE ZSFNOTEFILE(Z_PK INTEGER PRIMARY KEY,ZNOTE INTEGER,ZPERMANENTLYDELETED INTEGER,ZUNUSED INTEGER,ZFILENAME TEXT,ZUNIQUEIDENTIFIER TEXT);`);
    const note = input.prepare(
      "INSERT INTO ZSFNOTE VALUES(?,?,?,?,1.0004,2.9996,0,NULL,0,NULL,0,0)"
    );
    note.run(
      1,
      "NOTE-1",
      "Source",
      "# Source\n![](photo.png)\n![](photo.png)\n[target](bear://x-callback-url/open-note?id=NOTE-2)"
    );
    note.run(2, "NOTE-2", "Target", "目标正文");
    input.exec(
      "INSERT INTO ZSFNOTEFILE VALUES(1,1,0,0,'photo.png','FILE-1'),(2,1,0,0,'photo.png','FILE-2')"
    );
    input.close();
    const enex = await readFile(
      resolve("src/importers/__tests__/fixtures/upstream/image-size.enex"),
      "utf8"
    );
    const image = enex.match(/<data[^>]*>([\s\S]*?)<\/data>/)?.[1];
    if (!image) throw new Error("Missing image");
    for (const id of ["FILE-1", "FILE-2"]) {
      const folder = join(source, "Local Files", id);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "photo.png"), Buffer.from(image.replace(/\s/g, ""), "base64"));
    }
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
    await expect(
      wizard.getByRole("button", { name: "更改格式：" + "Bear", exact: true })
    ).toBeVisible({ timeout: 30000 });
    await wizard.getByRole("radio", { name: /^文章/ }).check();
    await wizard.getByRole("button", { name: "导入 2 篇", exact: true }).click();
    await expect(wizard.getByText(/^已导入 2 篇到/)).toBeVisible({
      timeout: 60000,
    });
    const database = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      const row = database
        .prepare(
          "SELECT c.content,o.created_at FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id WHERE a.title='Source'"
        )
        .get();
      const content = JSON.parse(String(row?.content));
      const images = [...nodes(content, "image"), ...nodes(content, "inline-image")];
      expect(images).toHaveLength(2);
      expect(new Set(images.map(node => node.url)).size).toBe(2);
      expect(images.every(node => String(node.url).startsWith("~/"))).toBe(true);
      expect(nodes(content, "content-link")).toHaveLength(1);
      expect(row?.created_at).toBe(978307201000);
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect
        .poll(() => database.prepare("SELECT count(*) AS n FROM articles").get()?.n)
        .toBe(0);
    } finally {
      database.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

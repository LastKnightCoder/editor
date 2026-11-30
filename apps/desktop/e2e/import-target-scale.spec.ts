import { test, expect, type ElectronApplication } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";

test.skip(!process.env.TAU_IMPORT_TARGET_STRESS, "显式执行已有项目位置容量验证");

test("existing-project picker uses actual SQLite bodies and verifies append/undo under a large target", async () => {
  test.setTimeout(240_000);
  const count = Number(process.env.TAU_IMPORT_TARGET_COUNT ?? 22000);
  const bodyBytes = 16 * 1024;
  const directory = await createSandbox("tau-ui-picker-pressure-");
  let running: ElectronApplication | undefined;
  try {
    const source = join(directory, "new-note.txt");
    await writeFile(source, "Newly imported body with Unicode 中文 and literal **syntax**");
    const { app, page } = await launch(
      directory,
      await availablePort(),
      value => {
        running = value;
      },
      undefined,
      "bootstrap-import-scale.cjs"
    );
    const databasePath = join(directory, "home/.editor/data.db");
    const db = new DatabaseSync(databasePath);
    const projectId = 70000000;
    const ids = Array.from({ length: count }, (_, i) => 60000000 + i);
    const digestTargets = (database: DatabaseSync) => {
      const hash = createHash("sha256");
      for (const row of database
        .prepare("SELECT id,content FROM contents WHERE id BETWEEN ? AND ? ORDER BY id")
        .iterate(ids[0], ids[count - 1]))
        hash.update(String(row.id)).update("\0").update(String(row.content));
      return hash.digest("hex");
    };
    let originalDigest = "";
    try {
      const now = Date.now();
      db.exec("BEGIN IMMEDIATE");
      db.prepare(
        "INSERT INTO project(id,create_time,update_time,title,desc,children,archived,pinned) VALUES(?,?,?,?,?,?,0,0)"
      ).run(projectId, now, now, "Large existing project", "[]", JSON.stringify(ids));
      const insertBody = db.prepare(
        "INSERT INTO contents(id,create_time,update_time,content,count,ref_count) VALUES(?,?,?,?,?,1)"
      );
      const insertItem = db.prepare(
        "INSERT INTO project_item(id,create_time,update_time,title,children,parents,projects,ref_type,ref_id,project_item_type,content_id,white_board_content_id,tags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
      );
      for (let i = 0; i < count; i++) {
        const body = JSON.stringify([
          {
            type: "paragraph",
            children: [
              {
                type: "formatted",
                text:
                  `${i}:` +
                  "大正文用于验证位置选择不应读取全文。".repeat(Math.ceil(bodyBytes / 48)),
              },
            ],
          },
        ]);
        insertBody.run(ids[i], now, now, body, body.length);
        insertItem.run(
          ids[i],
          now,
          now,
          `Target ${i}`,
          "[]",
          "[]",
          JSON.stringify([projectId]),
          "",
          0,
          "document",
          ids[i],
          0,
          "[]"
        );
      }
      db.exec("COMMIT");
      originalDigest = digestTargets(db);
    } finally {
      db.close();
    }
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, source);
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog");
    await wizard.getByRole("button", { name: "选择文件或 ZIP…", exact: true }).click();
    await expect(wizard.getByRole("button", { name: "导入 1 篇", exact: true })).toBeEnabled({
      timeout: 30000,
    });
    const heap = () =>
      page.evaluate(() => {
        const memory = (
          performance as Performance & {
            memory: { usedJSHeapSize: number; jsHeapSizeLimit: number };
          }
        ).memory;
        return {
          usedMiB: memory.usedJSHeapSize / 1048576,
          limitMiB: memory.jsHeapSizeLimit / 1048576,
        };
      });
    const baseline = await heap();
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("get-project-items-by-ids");
      ipcMain.handle("get-project-items-by-ids", () => {
        throw new Error("Target location selection must not fetch document bodies");
      });
    });
    await wizard.getByRole("radio", { name: /^已有项目/ }).check();
    const started = performance.now();
    await wizard.getByRole("button", { name: "Large existing project", exact: true }).click();
    await expect(wizard.getByRole("button", { name: "Target 0", exact: true })).toBeVisible({
      timeout: 120000,
    });
    const elapsedSeconds = (performance.now() - started) / 1000;
    const loaded = await heap();
    const mounted = await wizard.locator("aside button[aria-pressed]").count();
    const report = {
      scope:
        "production existing-project location picker with generated SQLite notes; no original-device claim",
      count,
      approximateBodyBytesPerNote: bodyBytes,
      baseline,
      loaded,
      mounted,
      elapsedSeconds,
    };
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(100);
    expect(loaded.usedMiB - baseline.usedMiB).toBeLessThan(160);
    await mkdir("output/import-scale", { recursive: true });
    console.log("PICKER_PRESSURE_OBSERVATION", JSON.stringify(report));
    await wizard.locator("aside [role=group]").evaluate(element => {
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
    });
    await wizard.getByRole("button", { name: `Target ${count - 1}`, exact: true }).click();
    await wizard.getByText("导入 1 篇", { exact: true }).click();
    await expect(wizard.getByText(/^已导入 1 篇到/)).toBeVisible({ timeout: 60000 });
    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const added = check
        .prepare("SELECT id,parents FROM project_item WHERE title='new-note'")
        .get();
      if (!added) throw new Error("Missing appended document");
      expect(JSON.parse(String(added?.parents))).toContain(ids[count - 1]);
      await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
      await page.getByRole("button", { name: "撤销导入", exact: true }).click();
      await expect(wizard).not.toBeVisible();
      expect(check.prepare("SELECT count(*) AS n FROM project_item").get()?.n).toBe(count);
      expect(check.prepare("SELECT count(*) AS n FROM project").get()?.n).toBe(1);
      expect(digestTargets(check)).toBe(originalDigest);
      await writeFile(
        resolve(`output/import-scale/project-target-${count}.json`),
        JSON.stringify(
          {
            ...report,
            status: "passed",
            appendAndUndo: "passed",
            preservedTargets: count,
            targetBodiesUnchanged: true,
          },
          null,
          2
        )
      );
    } finally {
      check.close();
    }
  } finally {
    await disposeSandbox(directory, running);
  }
});

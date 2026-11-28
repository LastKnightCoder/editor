import { test, expect, type ElectronApplication } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Y from "yjs";
import { NodeTree, type ContentNode, type ContentSessionSnapshot } from "@tau/collaboration";
import {
  prepareContentContract,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import {
  availablePort,
  close,
  createSandbox,
  desktop,
  disposeSandbox,
  invoke,
  launch,
  output,
  persistedNodes,
  subscribe,
  update,
} from "./content-production/harness";

type Check = { taskId: string; checked: boolean; text: string };
const text = (node: ContentNode): string =>
  node.children?.map(text).join("") ?? String(node.text ?? "");
function checks(nodes: ContentNode[]): Check[] {
  expect(nodes.map(node => node.type)).toEqual(["check-list"]);
  const list = nodes.find(node => node.type === "check-list");
  if (!list?.children) throw new Error("检查清单缺失");
  expect(list.children.every(node => node.type === "check-list-item")).toBe(true);
  return list.children.map(node => ({
    taskId: String(node.taskId),
    checked: Boolean(node.checked),
    text: text(node),
  }));
}
const subtreeIds = (node: ContentNode): string[] =>
  node.children ? [String(node.collabId), ...node.children.flatMap(subtreeIds)] : [];

test("待办描述连续编辑、保存失败退出及事务内外硬杀后完整重开", async () => {
  test.setTimeout(360_000);
  const directory = await createSandbox("tau-checklist-exit-");
  const reportDirectory = join(output, "../checklist-exit");
  await mkdir(reportDirectory, { recursive: true });
  const name = "checklist-exit";
  const databasePath = join(directory, "home/.editor", `${name}.db`);
  const journalPath = join(directory, "home/.editor/local-content/content.db");
  const stress = process.env.TAU_CHECKLIST_EXIT_STRESS === "1";
  const batches = stress ? 10 : 2,
    edits = stress ? 25 : 8;
  let running: ElectronApplication | undefined;
  let contentId = 0;
  const expected: Check[] = [{ taskId: "initial", checked: false, text: "初始🙂" }];
  let accepted = 0;
  let sequence = 0;
  const logs: string[] = [];
  const pageErrors: string[] = [];
  const rounds: Record<string, unknown>[] = [];
  const integrity = () => {
    for (const path of [databasePath, journalPath]) {
      const db = new DatabaseSync(path);
      try {
        expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally {
        db.close();
      }
    }
  };
  const disk = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const nodes = persistedNodes(db, contentId);
      const projected = checks(nodes);
      const identities = db
        .prepare("SELECT task_id FROM document_task_identities WHERE content_id=? ORDER BY task_id")
        .all(contentId);
      expect(identities.map(row => row.task_id)).toEqual(projected.map(item => item.taskId).sort());
      return projected;
    } finally {
      db.close();
    }
  };
  let contracts: ContentContractDictionary;
  let itemContract: string, paragraphContract: string;
  const item = (taskId: string, value: string): ContentNode => ({
    type: "check-list-item",
    collabId: `item-${taskId}`,
    tauContract: itemContract,
    taskId,
    checked: false,
    children: [
      {
        type: "paragraph",
        collabId: `text-${taskId}`,
        tauContract: paragraphContract,
        children: [{ type: "formatted", text: value }],
      },
    ],
  });
  try {
    for (const [round, mode] of [
      "normal",
      "force",
      "inside-transaction",
      "after-commit",
    ].entries()) {
      const started = Date.now();
      const { app, page } = await launch(directory, await availablePort(), app => {
        running = app;
      });
      for (const stream of [app.process().stdout, app.process().stderr])
        stream?.on("data", chunk => logs.push(String(chunk)));
      page.on("pageerror", error => pageErrors.push(error.message));
      await invoke(page, "create-or-connect-database", name);
      if (!contentId) {
        const group = await invoke<{ id: number }>(page, "todo:create-group", {
          title: "退出保全压力",
        });
        const todo = await invoke<{ descriptionContentId: number }>(page, "todo:create-item", {
          groupId: group.id,
          title: "清单保存压力",
          description: "待办描述",
        });
        contentId = todo.descriptionContentId;
        expect(contentId).toBeGreaterThan(0);
        const original = await invoke<{
          content: ContentNode[];
          contracts: ContentContractDictionary;
          revision: string;
        }>(page, "content:get-by-id", contentId);
        paragraphContract = String(original.content[0].tauContract);
        const list = await prepareContentContract("exit.check-list", {
          type: "check-list",
          dataVersion: 1,
          kind: "block",
        });
        const entry = await prepareContentContract("exit.check-list-item", {
          type: "check-list-item",
          dataVersion: 1,
          kind: "block",
        });
        itemContract = entry.id;
        contracts = { ...original.contracts, [list.id]: list.contract, [entry.id]: entry.contract };
        await invoke(page, "content:update", contentId, {
          expectedRevision: original.revision,
          contracts,
          content: [
            {
              type: "check-list",
              collabId: "list-root",
              tauContract: list.id,
              children: [item("initial", "初始🙂")],
            },
          ],
        });
      }
      const opened = await invoke<ContentSessionSnapshot>(page, "local-content:open-content", {
        contentId,
      });
      const view = await subscribe(page, opened.documentId, `pressure-view-${round}`);
      const doc = new Y.Doc({ gc: false });
      Y.applyUpdate(doc, Uint8Array.from(view.state));
      const tree = new NodeTree(doc);
      try {
        expect(checks(tree.snapshot())).toEqual(expected);
        await page.evaluate(({ documentId, viewId }) => {
          window.electron.on("collaboration:freeze", (_event, value) => {
            const request = value as { documentId: string; frozen: boolean; requestId?: string };
            if (request.documentId === documentId && request.frozen && request.requestId)
              void window.electron.invoke("local-content:freeze-ack", viewId, request.requestId);
          });
        }, view);
        const edit = async (structural = true) => {
          const vector = Y.encodeStateVector(doc);
          const list = tree.snapshot()[0];
          const current = list.children ?? [];
          const step = sequence++;
          if (structural && step % 20 === 0) {
            const taskId = `task-${step}`;
            tree.insertNode(
              item(taskId, `新增${step}🙂`),
              String(list.collabId),
              current.length,
              null
            );
            expected.push({ taskId, checked: false, text: `新增${step}🙂` });
          } else if (structural && step % 20 === 10 && expected.length > 2) {
            tree.removeNodes(subtreeIds(current[1]), null);
            expected.splice(1, 1);
          } else if (structural && step % 20 === 15 && expected.length > 1) {
            tree.moveNode(
              String(current[0].collabId),
              String(list.collabId),
              current.length - 1,
              null
            );
            const moved = expected.shift();
            if (!moved) throw new Error("待移动清单项缺失");
            expected.push(moved);
          } else {
            const index = step % expected.length;
            const node = current[index];
            const paragraph = node.children?.[0];
            if (!paragraph) throw new Error("清单文字节点缺失");
            const prefix = `[${step}中🙂]`;
            tree.insertText(String(paragraph.collabId), 0, prefix, null);
            expected[index].text = prefix + expected[index].text;
            expected[index].checked = !expected[index].checked;
            tree.setProperties(String(node.collabId), { checked: expected[index].checked }, null);
          }
          await update(page, view, Array.from(Y.encodeStateAsUpdate(doc, vector)));
          accepted++;
        };
        for (let batch = 0; batch < batches; batch++) {
          for (let editIndex = 0; editIndex < edits; editIndex++) await edit();
          await expect.poll(disk, { timeout: 15000 }).toEqual(expected);
        }
        const beforeTail = structuredClone(expected);
        if (mode === "force") {
          const db = new DatabaseSync(databasePath);
          try {
            db.exec(
              `CREATE TRIGGER reject_checklist_exit BEFORE UPDATE OF content ON content_document_blocks WHEN NEW.content_id=${contentId} BEGIN SELECT RAISE(ABORT,'CHECKLIST_TEST_PROJECTION_BLOCKED'); END`
            );
          } finally {
            db.close();
          }
          await edit(false);
          await invoke(page, "close-window");
          const dialog = page.getByRole("dialog");
          await expect(dialog).toBeVisible();
          await dialog.getByRole("button", { name: "继续编辑", exact: true }).click();
          await expect(dialog).toBeHidden();
          await edit(false);
          await invoke(page, "close-window");
          await expect(dialog).toBeVisible();
          const exited = new Promise<number | null>(resolve =>
            app.process().once("exit", code => resolve(code))
          );
          await dialog.getByRole("button", { name: "仍然退出", exact: true }).click();
          expect(await exited).toBe(0);
          running = undefined;
          expect(disk()).toEqual(beforeTail);
          const db2 = new DatabaseSync(databasePath);
          try {
            db2.exec("DROP TRIGGER reject_checklist_exit");
          } finally {
            db2.close();
          }
        } else if (mode === "inside-transaction" || mode === "after-commit") {
          const marker = join(directory, `${mode}.json`);
          await app.evaluate(
            (_electron, fault) => {
              (
                globalThis as unknown as { __tauContentProductionProjectionCrash: typeof fault }
              ).__tauContentProductionProjectionCrash = fault;
            },
            { database: databasePath, contentId, phase: mode, marker }
          );
          const exited = new Promise<void>(resolve => app.process().once("exit", () => resolve()));
          await edit(false);
          await exited;
          running = undefined;
          const fault = JSON.parse(await readFile(marker, "utf8"));
          expect(fault.phase).toBe(mode);
          expect(fault.before).not.toBe(fault.after);
          expect(disk()).toEqual(mode === "inside-transaction" ? beforeTail : expected);
        } else {
          await close(app);
          running = undefined;
          expect(disk()).toEqual(expected);
        }
        integrity();
        rounds.push({
          mode,
          edits: accepted,
          elapsedMs: Date.now() - started,
          integrity: "ok",
          taskCount: expected.length,
        });
      } finally {
        tree.dispose();
        doc.destroy();
      }
    }
    const { app, page } = await launch(directory, await availablePort(), app => {
      running = app;
    });
    await invoke(page, "create-or-connect-database", name);
    const opened = await invoke<ContentSessionSnapshot>(page, "local-content:open-content", {
      contentId,
    });
    const view = await subscribe(page, opened.documentId, "last-reopen");
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, Uint8Array.from(view.state));
    const tree = new NodeTree(doc);
    try {
      expect(checks(tree.snapshot())).toEqual(expected);
    } finally {
      tree.dispose();
      doc.destroy();
    }
    await invoke(page, "local-content:unsubscribe", view.viewId);
    await expect.poll(disk, { timeout: 15000 }).toEqual(expected);
    await close(app);
    running = undefined;
    integrity();
    expect(
      logs.filter(line => line.includes("UNIQUE constraint failed: document_task_identities"))
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
    await writeFile(
      join(reportDirectory, "result.json"),
      JSON.stringify(
        {
          stress,
          acceptedUpdates: accepted,
          rounds,
          finalIntegrity: "ok",
          reopenedMatches: true,
          duplicateIdentityErrors: 0,
          pageErrors,
          artifactSha256: createHash("sha256")
            .update(await readFile(join(desktop, "dist-electron/main/index.js")))
            .digest("hex"),
        },
        null,
        2
      )
    );
  } finally {
    await writeFile(join(reportDirectory, "runtime.log"), logs.join(""));
    await disposeSandbox(directory, running);
  }
});

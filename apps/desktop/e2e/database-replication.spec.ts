import { test, expect, _electron, type ElectronApplication, type Page } from "@playwright/test";
import { randomUUID, createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { startLocalReplicaRelay } from "../src-electron/main/modules/database-replication/local-relay";
import * as Y from "yjs";
import {
  WhiteboardModel,
  NodeTree,
  readNodeDocument,
  collectNodeDocumentResources,
  type DocumentHistoryEntry,
  type DocumentHistoryPreview,
} from "@tau/collaboration";
import { prepareBuiltinWhiteboardTypes } from "@tau/whiteboard/contracts";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import type { WhiteboardDocumentOpen } from "@/types/whiteboard-document";
import {
  availablePort,
  open as openContent,
  subscribe as subscribeContent,
  append as appendContent,
  update as updateContent,
} from "./content-production/harness";

const desktop = resolve(__dirname, ".."),
  localRequire = createRequire(join(desktop, "package.json"));
const applications: ElectronApplication[] = [];
async function invoke<T>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ({ channel, args }) =>
      (
        window as unknown as {
          electron: { invoke(channel: string, ...args: unknown[]): Promise<unknown> };
        }
      ).electron.invoke(channel, ...args),
    { channel, args }
  ) as Promise<T>;
}
async function launch(
  directory: string,
  relayUrl: string,
  offline = false,
  validationTables: readonly string[] = ["home_panel_layout", "todo_group", "todo_item"]
): Promise<{ application: ElectronApplication; page: Page }> {
  const port = await availablePort();
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        !["ELECTRON_RUN_AS_NODE", "VITE_DEV_SERVER_URL"].includes(name) && typeof value === "string"
    )
  ) as Record<string, string>;
  const application = await _electron.launch({
    executablePath: localRequire("electron"),
    args: [
      join(desktop, "e2e/content-production/bootstrap.cjs"),
      `--user-data-dir=${join(directory, "user-data")}`,
    ],
    cwd: desktop,
    env: {
      ...environment,
      TAU_HOME_DIR: join(directory, "home"),
      TAU_TELEMETRY_DISABLED: "1",
      TAU_CONTENT_PRODUCTION_DIRECTORY: directory,
      TAU_CONTENT_PRODUCTION_APP: desktop,
      TAU_CONTENT_PRODUCTION_PORT: String(port),
      TAU_CONTENT_PRODUCTION_FOREGROUND_TIMING: "1",
      TAU_REPLICA_VALIDATION: "1",
      TAU_REPLICA_RELAY_URL: relayUrl,
    },
    timeout: 60000,
  });
  applications.push(application);
  application
    .process()
    .stdout?.on("data", bytes => appendFileSync(join(directory, "main.stdout.log"), bytes));
  application
    .process()
    .stderr?.on("data", bytes => appendFileSync(join(directory, "main.stderr.log"), bytes));
  const page = await application.firstWindow();
  await page.waitForFunction(
    () => Boolean((window as unknown as { electron?: unknown }).electron),
    { timeout: 60000 }
  );
  await expect
    .poll(() => invoke(page, "database-replica:status", "data.db"), { timeout: 90000 })
    .toMatchObject({
      phase: offline ? "error" : "idle",
      validationTables,
    });
  return { application, page };
}
async function openTodos(page: Page) {
  writeFileSync(
    test.info().outputPath(`page-state-${randomUUID()}.json`),
    JSON.stringify(
      await page.evaluate(() => ({
        url: location.href,
        body: document.body.innerText,
        html: document.body.innerHTML.slice(0, 12000),
      })),
      null,
      2
    )
  );
  const onboarding = page.getByRole("button", { name: "先全部打开", exact: true });
  if (await onboarding.isVisible()) await onboarding.click();
  await page
    .getByRole("button", { name: /^(待办|待辦|Tasks|Todos)$/ })
    .first()
    .click();
  await expect(page.getByRole("heading", { name: /^(待办|待辦|Tasks|Todos)$/ })).toBeVisible();
}

test("真实正文附件自动准备、跨端读取和重开保留原编辑器", async () => {
  test.setTimeout(240000);
  const directory = resolve(desktop, "../../output/replica-desktop-resource-live", randomUUID());
  mkdirSync(directory, { recursive: true });
  const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
    source = randomUUID(),
    epoch = randomUUID();
  const tables = [
    "articles",
    "cards",
    "content_document_states",
    "content_documents",
    "content_history_versions",
    "contents",
    "entity_identities",
    "library_identity",
    "todo_group",
    "todo_item",
    "todo_note_link",
    "resource_blobs",
    "content_history_resources",
  ].sort();
  const folders = [join(directory, "a"), join(directory, "b")];
  for (const [index, folder] of folders.entries()) {
    const root = join(folder, "home/.editor");
    mkdirSync(join(root, "resources"), { recursive: true });
    writeFileSync(
      join(root, "setting.json"),
      JSON.stringify({
        language: "zh-CN",
        database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
        sync: { autoSyncEnabled: false },
      })
    );
    writeFileSync(
      join(root, "replica-validation.json"),
      JSON.stringify({
        database: "data.db",
        profile: "resource-notes",
        tables,
        source,
        epoch,
        actor: `resource-${index}`,
        join: index === 1,
        url: relay.url,
        token: relay.token,
      })
    );
  }
  const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64"
    ),
    file = join(folders[0], "home/.editor/resources/原图.png");
  writeFileSync(file, png);
  const openCard = async (page: Page, text: string) => {
    const onboarding = page.getByRole("button", { name: "先全部打开", exact: true });
    if (await onboarding.isVisible()) await onboarding.click();
    await page.getByRole("button", { name: "卡片库", exact: true }).first().click();
    const card = page
      .getByRole("article")
      .filter({ hasText: text })
      .and(page.locator(":visible"))
      .first();
    await card.hover({ timeout: 30000 });
    await card.getByTitle("进入详情", { exact: true }).click();
    const editor = page
      .locator('[data-slate-editor="true"][contenteditable="true"]:visible')
      .first();
    await expect(editor).toContainText(text, { timeout: 30000 });
    return editor;
  };
  try {
    const a = await launch(folders[0], relay.url, false, tables),
      b = await launch(folders[1], relay.url, false, tables),
      text = `附件正文-${randomUUID()}`;
    const cardA = await invoke<{ id: number; contentId: number }>(a.page, "create-card", {
      tags: [],
      isTop: false,
      count: text.length,
      content: [
        { type: "image", url: file, children: [{ type: "formatted", text: "" }] },
        { type: "paragraph", children: [{ type: "formatted", text }] },
      ],
    });
    const cold = await invoke<import("@/types/content").IContent>(
      a.page,
      "content:get-by-id",
      cardA.contentId
    );
    if (!cold.revision) throw new Error("冷写正文缺少修订");
    const coldContent = structuredClone(cold.content),
      coldImage = coldContent.find(node => node.type === "image"),
      coldParagraph = coldContent.find(node => node.type === "paragraph");
    if (
      !coldImage ||
      coldImage.type !== "image" ||
      !coldParagraph ||
      coldParagraph.type !== "paragraph"
    )
      throw new Error("冷写正文节点缺失");
    writeFileSync(file, Buffer.concat([png, Buffer.from("cold-file-overwrite")]));
    coldImage.url = file;
    const coldLeaf = coldParagraph.children[0];
    if (!coldLeaf || !("text" in coldLeaf)) throw new Error("冷写段落缺失");
    coldLeaf.text += "[关闭正文写入]";
    await invoke(a.page, "content:update", cardA.contentId, {
      content: coldContent,
      contracts: cold.contracts,
      expectedRevision: cold.revision,
    });
    const aEditor = await openCard(a.page, text),
      bEditor = await openCard(b.page, text);
    await expect(bEditor).toContainText("[关闭正文写入]", { timeout: 30000 });
    const original = await bEditor.elementHandle();
    await bEditor.click();
    await b.page.keyboard.press("Control+End");
    await expect
      .poll(
        async () =>
          bEditor
            .locator("img")
            .evaluateAll(nodes =>
              nodes.some(
                node => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0
              )
            ),
        { timeout: 30000 }
      )
      .toBe(true);
    const cardB = (
      await invoke<{ id: number; contentId: number; content: unknown[] }[]>(b.page, "get-all-cards")
    ).find(card => JSON.stringify(card.content).includes(text));
    if (!cardB) throw new Error("接收卡片缺失");
    const openedA = await openContent(a.page, cardA),
      viewA = await subscribeContent(a.page, openedA.documentId, randomUUID());
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, Uint8Array.from(viewA.state));
    const tree = new NodeTree(doc);
    let reference = "";
    try {
      reference = collectNodeDocumentResources(doc)[0] ?? "";
      expect(reference).toMatch(/^tau-resource:/);
      const image = readNodeDocument(doc).content.find(node => node.type === "image");
      if (!image?.collabId) throw new Error("图片节点缺失");
      const second = join(folders[0], "home/.editor/resources/第二图.png");
      writeFileSync(second, Buffer.concat([png, Buffer.from("second-resource")]));
      const vector = Y.encodeStateVector(doc);
      tree.setProperties(image.collabId, { url: second }, "resource-live");
      await updateContent(a.page, viewA, Array.from(Y.encodeStateAsUpdate(doc, vector)));
    } finally {
      tree.dispose();
      doc.destroy();
    }
    await aEditor.click();
    await a.page.keyboard.press("Control+End");
    await a.page.keyboard.insertText("-资源后继续输入");
    await expect(bEditor).toContainText("-资源后继续输入", { timeout: 30000 });
    expect(
      await original?.evaluate(
        node =>
          node === document.querySelector('[data-slate-editor="true"][contenteditable="true"]')
      )
    ).toBe(true);
    const openedB = await openContent(b.page, cardB),
      viewB = await subscribeContent(b.page, openedB.documentId, randomUUID()),
      received = new Y.Doc({ gc: false });
    Y.applyUpdate(received, Uint8Array.from(viewB.state));
    let finalReference = "";
    try {
      finalReference = collectNodeDocumentResources(received)[0] ?? "";
      expect(finalReference).toMatch(/^tau-resource:/);
      expect(finalReference).not.toBe(reference);
    } finally {
      received.destroy();
    }
    let local = "";
    await expect
      .poll(
        async () => {
          try {
            local = await invoke<string>(
              b.page,
              "local-content:resource",
              openedB.documentId,
              finalReference
            );
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 30000 }
      )
      .toBe(true);
    expect(createHash("sha256").update(readFileSync(local)).digest("hex")).toBe(
      createHash("sha256")
        .update(Buffer.concat([png, Buffer.from("second-resource")]))
        .digest("hex")
    );
    let historical: DocumentHistoryPreview | undefined;
    await expect
      .poll(
        async () => {
          const entries = await invoke<DocumentHistoryEntry[]>(
            b.page,
            "local-content:history-list",
            openedB.documentId
          );
          for (const entry of entries) {
            const preview = await invoke<DocumentHistoryPreview>(
              b.page,
              "local-content:history-preview",
              openedB.documentId,
              entry.sequence
            );
            const resource = preview.value.content.find(node => node.type === "image")?.url;
            if (
              typeof resource === "string" &&
              resource &&
              !preview.pendingResourceCount &&
              !preview.unavailableResourceCount &&
              createHash("sha256").update(readFileSync(resource)).digest("hex") ===
                createHash("sha256").update(png).digest("hex")
            ) {
              historical = preview;
              return true;
            }
          }
          return false;
        },
        { timeout: 30000 }
      )
      .toBe(true);
    if (!historical) throw new Error("原图历史版本缺失");
    for (const entry of await invoke<DocumentHistoryEntry[]>(
      b.page,
      "local-content:history-list",
      openedB.documentId
    )) {
      const preview = await invoke<DocumentHistoryPreview>(
        b.page,
        "local-content:history-preview",
        openedB.documentId,
        entry.sequence
      );
      expect(preview.unavailableResourceCount ?? 0).toBe(0);
    }
    historical = await invoke<DocumentHistoryPreview>(
      b.page,
      "local-content:history-preview",
      openedB.documentId,
      historical.entry.sequence
    );
    await invoke(b.page, "local-content:history-apply", openedB.documentId, {
      kind: "restore",
      operationId: randomUUID(),
      sequence: historical.entry.sequence,
      versionKey: historical.entry.versionKey,
      expectedRevision: historical.headRevision,
    });
    await expect(bEditor).not.toContainText("-资源后继续输入");
    await expect(aEditor).not.toContainText("-资源后继续输入", { timeout: 30000 });
    await bEditor.click();
    await b.page.keyboard.press("Control+End");
    await b.page.keyboard.insertText("-恢复后继续输入");
    await expect(aEditor).toContainText("-恢复后继续输入", { timeout: 30000 });
    expect(
      await original?.evaluate(
        node =>
          node === document.querySelector('[data-slate-editor="true"][contenteditable="true"]')
      )
    ).toBe(true);
    await b.application.close();
    applications.splice(applications.indexOf(b.application), 1);
    const reopened = await launch(folders[1], relay.url, false, tables),
      editor = await openCard(reopened.page, text);
    await expect(editor).toContainText("-恢复后继续输入");
    await expect
      .poll(
        async () =>
          editor
            .locator("img")
            .evaluateAll(nodes =>
              nodes.some(
                node => node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0
              )
            ),
        { timeout: 30000 }
      )
      .toBe(true);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          directory,
          realApplication: true,
          actualImageReadable: true,
          historicalImageReadable: true,
          historicalRestore: true,
          coldWriteBeforeOpen: true,
          noUnresolvedNewHistory: true,
          automaticResourcePreparation: true,
          editorPreserved: true,
          resourceReplacementReplicated: true,
          reopened: true,
          reference: finalReference,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
    writeFileSync(
      resolve(desktop, "../../output/replica-business/content-resource-live-latest.json"),
      JSON.stringify({ directory, reference: finalReference }, null, 2)
    );
  } finally {
    for (const app of applications.splice(0)) {
      await app
        .windows()[0]
        ?.evaluate(() => window.electron.invoke("close-all-database"))
        .catch(() => undefined);
      await app.close().catch(() => undefined);
    }
    await relay.close();
  }
});

test("两个正式 Tau 实例自动复制真实写入，接收保留页面草稿并在断网及重开后补齐", async () => {
  test.setTimeout(240000);
  const directory = resolve(desktop, "../../output/replica-desktop-live", randomUUID());
  mkdirSync(directory, { recursive: true });
  const relayFile = join(directory, "relay.db");
  let relay = await startLocalReplicaRelay({ database: relayFile });
  let relayClosed = false;
  const relayUrl = relay.url,
    relayToken = relay.token,
    relayPort = Number(new URL(relayUrl).port),
    source = randomUUID(),
    epoch = randomUUID();
  const folders = [join(directory, "a"), join(directory, "b")];
  for (const [index, folder] of folders.entries()) {
    const appDirectory = join(folder, "home/.editor");
    mkdirSync(appDirectory, { recursive: true });
    writeFileSync(
      join(appDirectory, "setting.json"),
      JSON.stringify({
        language: "zh-CN",
        database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
        sync: { autoSyncEnabled: false },
      })
    );
    writeFileSync(
      join(appDirectory, "replica-validation.json"),
      JSON.stringify({
        database: "data.db",
        tables: ["todo_group", "todo_item", "home_panel_layout"],
        profile: "basic-todos",
        source,
        epoch,
        actor: `desktop-${index}`,
        join: index === 1,
        url: relayUrl,
        token: relayToken,
      })
    );
  }
  try {
    const a = await launch(folders[0], relayUrl),
      b = await launch(folders[1], relayUrl);
    const connection = await invoke<{ connectionId: string }>(
      b.page,
      "create-or-connect-database",
      "data.db",
      false,
      "normal"
    );
    await openTodos(b.page);
    const first = `sync-first-${randomUUID()}`,
      second = `sync-second-${randomUUID()}`;
    const group = await invoke<{ id: number }>(a.page, "todo:create-group", { title: first });
    await expect(b.page.getByText(first, { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await b.page.getByRole("radio", { name: "按项目", exact: true }).click();
    await openTodos(a.page);
    const taskTitle = `sync-task-${randomUUID()}`;
    const sourceForm = a.page.getByPlaceholder(/^(添加任务|新增待辦|Add a task)/);
    await sourceForm.fill(taskTitle);
    await sourceForm.press("Enter");
    await expect
      .poll(async () =>
        (
          await invoke<{ title: string }[]>(a.page, "todo:list-items-by-type", { type: "all" })
        ).some(row => row.title === taskTitle)
      )
      .toBe(true);
    const task = (
      await invoke<{ id: number; title: string }[]>(a.page, "todo:list-items-by-type", {
        type: "all",
      })
    ).find(row => row.title === taskTitle);
    if (!task) throw new Error("正式待办表单没有提交任务");
    await expect(b.page.getByText(taskTitle, { exact: true }).first()).toBeVisible({
      timeout: 15000,
    });
    const draft = b.page.getByPlaceholder(/^(添加任务|新增待辦|Add a task)/);
    await draft.fill("尚未提交的草稿");
    await draft.focus();
    await draft.evaluate(element => {
      (window as unknown as { replicaDraft?: Element }).replicaDraft = element;
      if (element instanceof HTMLInputElement) element.setSelectionRange(2, 5);
    });
    await b.page.evaluate(() => {
      (window as unknown as { replicaDocument?: string }).replicaDocument = "same-document";
    });
    await invoke(a.page, "todo:create-group", { title: second });
    await expect(b.page.getByText(second, { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(draft).toHaveValue("尚未提交的草稿");
    const renamed = `${taskTitle}-renamed`;
    await invoke(a.page, "todo:update-item", { id: task.id, title: renamed, priority: "high" });
    await expect(b.page.getByText(renamed, { exact: true }).first()).toBeVisible({
      timeout: 15000,
    });
    await expect(
      invoke(a.page, "todo:update-item", { id: task.id, dueAt: Date.now(), title: "must-rollback" })
    ).rejects.toThrow("复制验证仅支持");
    await invoke(a.page, "todo:toggle-complete-cascade", { id: task.id, isCompleted: true });
    await expect
      .poll(
        async () =>
          (
            await invoke<{ title: string; isCompleted: boolean }[]>(
              b.page,
              "todo:list-items-by-type",
              { type: "all" }
            )
          ).find(row => row.title === renamed)?.isCompleted
      )
      .toBe(true);
    const deletedTitle = `sync-delete-${randomUUID()}`;
    const deleted = await invoke<{ id: number }>(a.page, "todo:create-item", {
      groupId: group.id,
      title: deletedTitle,
    });
    await expect(b.page.getByText(deletedTitle, { exact: true }).first()).toBeVisible({
      timeout: 15000,
    });
    await invoke(a.page, "todo:delete-item-cascade", { id: deleted.id });
    await expect(b.page.getByText(deletedTitle, { exact: true })).toHaveCount(0);
    await expect(draft).toHaveValue("尚未提交的草稿");
    expect(
      await draft.evaluate(
        element =>
          (window as unknown as { replicaDraft?: Element }).replicaDraft === element &&
          document.activeElement === element &&
          element instanceof HTMLInputElement &&
          element.selectionStart === 2 &&
          element.selectionEnd === 5
      )
    ).toBe(true);
    expect(
      await b.page.evaluate(
        () => (window as unknown as { replicaDocument?: string }).replicaDocument
      )
    ).toBe("same-document");
    expect(
      (
        await invoke<{ connectionId: string }>(
          b.page,
          "create-or-connect-database",
          "data.db",
          false,
          "normal"
        )
      ).connectionId
    ).toBe(connection.connectionId);
    await relay.close();
    relayClosed = true;
    const offline = `sync-offline-${randomUUID()}`;
    const offlineGroupA = await invoke<{ id: number }>(a.page, "todo:create-group", {
      title: offline,
    });
    await invoke(b.page, "close-all-database");
    await b.application.close();
    applications.splice(applications.indexOf(b.application), 1);
    const reopened = await launch(folders[1], relayUrl, true);
    await openTodos(reopened.page);
    await expect(reopened.page.getByText(first, { exact: true }).first()).toBeVisible();
    const offlineB = `sync-offline-b-${randomUUID()}`;
    const offlineGroupB = await invoke<{ id: number }>(reopened.page, "todo:create-group", {
      title: offlineB,
    });
    expect(offlineGroupB.id).toBe(offlineGroupA.id);
    const batch = process.env.TAU_REPLICA_LIVE_STRESS === "1" ? 48 : 1;
    const expectedTasks: { title: string; project: string; priority: string }[] = [];
    for (let index = 0; index < batch; index++) {
      for (const [page, owner, project, actor] of [
        [a.page, offlineGroupA, offline, "a"],
        [reopened.page, offlineGroupB, offlineB, "b"],
      ] as const) {
        const title = `offline-task-${actor}-${index}-${randomUUID()}`,
          priority = ["low", "medium", "high"][index % 3];
        await invoke(page, "todo:create-item", {
          groupId: owner.id,
          title,
          priority,
          tags: ["offline", actor],
        });
        expectedTasks.push({ title, project, priority });
      }
    }
    relay = await startLocalReplicaRelay({
      database: relayFile,
      token: relayToken,
      port: relayPort,
    });
    relayClosed = false;
    await expect(reopened.page.getByText(offline, { exact: true }).first()).toBeVisible({
      timeout: 20000,
    });
    await openTodos(a.page);
    await expect(a.page.getByText(offlineB, { exact: true }).first()).toBeVisible({
      timeout: 20000,
    });
    await expect
      .poll(
        async () => {
          const items = await invoke<{ title: string; groupId: number; priority: string }[]>(
            reopened.page,
            "todo:list-items-by-type",
            { type: "all" }
          );
          return items.filter(row => row.title.startsWith("offline-task-")).length;
        },
        { timeout: 60000 }
      )
      .toBe(batch * 2);
    for (const page of [a.page, reopened.page]) {
      const groups = await invoke<{ id: number; title: string }[]>(page, "todo:list-groups");
      const items = await invoke<{ title: string; groupId: number; priority: string }[]>(
        page,
        "todo:list-items-by-type",
        { type: "all" }
      );
      for (const expected of expectedTasks) {
        const item = items.find(row => row.title === expected.title);
        expect(item?.priority).toBe(expected.priority);
        expect(groups.find(row => row.id === item?.groupId)?.title).toBe(expected.project);
      }
      expect(groups.filter(row => row.title === offline || row.title === offlineB)).toHaveLength(2);
    }
    const audits = await Promise.all(
      [a.application, reopened.application].map(application =>
        application.evaluate(
          () =>
            (
              globalThis as unknown as {
                __tauContentProductionAudit: {
                  entry: string;
                  directory: string;
                  sqliteFiles: string[];
                };
              }
            ).__tauContentProductionAudit
        )
      )
    );
    writeFileSync(join(directory, "audits.json"), JSON.stringify(audits, null, 2));
    expect(
      audits.every(
        audit =>
          resolve(audit.entry) === resolve(desktop, "dist-electron/main/index.js") &&
          audit.sqliteFiles.length > 0
      )
    ).toBe(true);
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          realProductionEntry: true,
          originatedFromRealTodoForm: true,
          offlineTasks: batch * 2,
          sameLocalProjectIdsRemapped: true,
          scope: [
            "todo_group",
            "todo_item:normal-without-body-dates-reminders",
            "home_panel_layout",
          ],
          todoCreateRenameCompleteDelete: true,
          unsupportedTodoWriteRefused: true,
          automaticReplication: true,
          receiverDraftFocusAndSelectionPreserved: true,
          receiverConnectionPreserved: true,
          offlineRestartRecovery: true,
          sqliteFilesIsolatedByConstructorGuard: true,
          audits,
          fullGoalComplete: false,
        },
        null,
        2
      )
    );
  } finally {
    for (const application of applications.splice(0)) {
      await application
        .windows()[0]
        ?.evaluate(() =>
          (
            window as unknown as { electron: { invoke(channel: string): Promise<unknown> } }
          ).electron.invoke("close-all-database")
        )
        .catch(() => undefined);
      await application.close().catch(() => undefined);
    }
    if (!relayClosed) await relay.close();
  }
});

test("真实正文编辑器双向增量合入，保留原编辑器、焦点、撤销并在离线重开后恢复", async () => {
  test.setTimeout(process.env.TAU_REPLICA_CONTENT_STRESS === "1" ? 360000 : 240000);
  const directory = resolve(desktop, "../../output/replica-desktop-content-live", randomUUID());
  mkdirSync(directory, { recursive: true });
  const relayFile = join(directory, "relay.db");
  let relay = await startLocalReplicaRelay({ database: relayFile });
  let relayClosed = false;
  const relayUrl = relay.url,
    relayToken = relay.token,
    relayPort = Number(new URL(relayUrl).port);
  const source = randomUUID(),
    epoch = randomUUID(),
    tables = [
      "articles",
      "cards",
      "content_document_states",
      "content_documents",
      "content_history_versions",
      "contents",
      "entity_identities",
      "library_identity",
      "todo_group",
      "todo_item",
      "todo_note_link",
    ];
  const folders = [join(directory, "a"), join(directory, "b")];
  for (const [index, folder] of folders.entries()) {
    const appDirectory = join(folder, "home/.editor");
    mkdirSync(appDirectory, { recursive: true });
    writeFileSync(
      join(appDirectory, "setting.json"),
      JSON.stringify({
        language: "zh-CN",
        database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
        sync: { autoSyncEnabled: false },
      })
    );
    writeFileSync(
      join(appDirectory, "replica-validation.json"),
      JSON.stringify({
        database: "data.db",
        profile: "basic-notes",
        tables,
        source,
        epoch,
        actor: `content-${index}`,
        join: index === 1,
        url: relayUrl,
        token: relayToken,
      })
    );
  }
  const openCards = async (page: Page) => {
    const onboarding = page.getByRole("button", { name: "先全部打开", exact: true });
    if (await onboarding.isVisible()) await onboarding.click();
    await page.getByRole("button", { name: "卡片库", exact: true }).first().click();
  };
  const openEditor = async (page: Page, text: string) => {
    await openCards(page);
    const card = page
      .getByRole("article")
      .filter({ hasText: text })
      .and(page.locator(":visible"))
      .first();
    await card.hover({ timeout: 30000 });
    await card.getByTitle("进入详情", { exact: true }).click();
    const editor = page
      .locator('[data-slate-editor="true"][contenteditable="true"]:visible')
      .first();
    await expect(editor).toContainText(text, { timeout: 30000 });
    return editor;
  };
  const appendText = async (page: Page, editor: ReturnType<Page["locator"]>, text: string) => {
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(text);
  };
  try {
    const a = await launch(folders[0], relayUrl, false, tables),
      b = await launch(folders[1], relayUrl, false, tables);
    const initial = `正文同步-${randomUUID()}`;
    await openCards(a.page);
    await a.page.getByRole("button", { name: "新建卡片", exact: true }).click();
    const createDialog = a.page.getByRole("dialog", { name: "新建卡片", exact: true });
    const creationEditor = createDialog.locator(
      '[data-slate-editor="true"][contenteditable="true"]'
    );
    await creationEditor.click();
    await a.page.keyboard.insertText(initial);
    await expect(creationEditor).toContainText(initial);
    await createDialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(createDialog).toBeHidden({ timeout: 30000 });
    const aEditor = await openEditor(a.page, initial),
      bEditor = await openEditor(b.page, initial);
    const connection = await invoke<{ connectionId: string }>(
      b.page,
      "create-or-connect-database",
      "data.db",
      false,
      "normal"
    );
    await bEditor.click();
    await b.page.keyboard.press("Control+Home");
    for (let step = 0; step < 3; step++) await b.page.keyboard.press("ArrowRight");
    const selection = () =>
      b.page.evaluate(() => {
        const current = window.getSelection();
        return current
          ? {
              anchor: current.anchorOffset,
              focus: current.focusOffset,
              collapsed: current.isCollapsed,
            }
          : null;
      });
    const originalSelection = await selection();
    await bEditor.evaluate(element => {
      (window as unknown as { replicaEditor: Element }).replicaEditor = element;
    });
    await b.page.evaluate(() => {
      (window as unknown as { replicaDocument: string }).replicaDocument = "unchanged-document";
    });
    await appendText(a.page, aEditor, "-电脑A");
    await expect(bEditor).toContainText("-电脑A", { timeout: 30000 });
    expect(await selection()).toEqual(originalSelection);
    expect(
      await bEditor.evaluate(
        element =>
          element === (window as unknown as { replicaEditor: Element }).replicaEditor &&
          element.contains(document.activeElement)
      )
    ).toBe(true);
    expect(
      await b.page.evaluate(
        () => (window as unknown as { replicaDocument: string }).replicaDocument
      )
    ).toBe("unchanged-document");
    expect(
      await invoke(b.page, "create-or-connect-database", "data.db", false, "normal")
    ).toMatchObject({ connectionId: connection.connectionId });
    await bEditor.click();
    await b.page.keyboard.press("Control+Home");
    for (let step = 0; step < 3; step++) await b.page.keyboard.press("ArrowRight");
    const compositionPosition = await bEditor.evaluate(element => {
      const selected = window.getSelection();
      if (!selected?.anchorNode || !element.contains(selected.anchorNode))
        throw new Error("合成输入未聚焦正文");
      const range = document.createRange();
      range.selectNodeContents(element);
      range.setEnd(selected.anchorNode, selected.anchorOffset);
      return { offset: range.toString().length, text: element.textContent ?? "" };
    });
    const cdp = await b.page.context().newCDPSession(b.page);
    await cdp.send("Input.imeSetComposition", {
      text: "输入中",
      selectionStart: 3,
      selectionEnd: 3,
    });
    const startedComposition = await bEditor.evaluate(element => ({
      text: element.textContent,
      anchor: window.getSelection()?.anchorOffset,
      focused: document.hasFocus(),
      active: element.contains(document.activeElement),
    }));
    const cards = await invoke<{ id: number; contentId: number }[]>(a.page, "cards:get-scoped", {
      databaseName: "data.db",
    });
    const content = await openContent(a.page, cards[0]);
    const subscribed = await subscribeContent(
      a.page,
      content.documentId,
      `composition-source-${randomUUID()}`
    );
    await updateContent(
      a.page,
      subscribed,
      appendContent(subscribed, `${initial}-电脑A`, "-合成期间远端").bytes
    );
    await invoke(a.page, "local-content:unsubscribe", subscribed.viewId);
    await expect
      .poll(
        async () => {
          const rows = await invoke(b.page, "cards:get-scoped", { databaseName: "data.db" });
          return JSON.stringify(rows).includes("-合成期间远端");
        },
        { timeout: 30000 }
      )
      .toBe(true);
    await cdp.send("Input.insertText", { text: "中文输入" });
    await cdp.detach();
    await expect(bEditor).toContainText("中文输入", { timeout: 15000 });
    await expect(bEditor).toContainText("-合成期间远端", { timeout: 30000 });
    await expect(aEditor).toContainText("中文输入", { timeout: 30000 });
    const composed = await bEditor.innerText();
    writeFileSync(
      join(directory, "composition.json"),
      JSON.stringify(
        { before: compositionPosition, started: startedComposition, after: composed },
        null,
        2
      )
    );
    expect(composed.indexOf("中文输入")).toBe(compositionPosition.offset);
    await relay.close();
    relayClosed = true;
    const cardA = (
      await invoke<{ id: number; contentId: number }[]>(a.page, "cards:get-scoped", {
        databaseName: "data.db",
      })
    )[0];
    const cardB = (
      await invoke<{ id: number; contentId: number }[]>(b.page, "cards:get-scoped", {
        databaseName: "data.db",
      })
    )[0];
    type EntityReference = { sourceId: string; kind: string; entityId: string };
    const [referenceA, referenceB] = await Promise.all([
      invoke<EntityReference>(
        a.page,
        "whiteboard-document:reference-entity",
        "data.db",
        "card",
        cardA.id
      ),
      invoke<EntityReference>(
        b.page,
        "whiteboard-document:reference-entity",
        "data.db",
        "card",
        cardB.id
      ),
    ]);
    expect(referenceA.entityId).not.toBe(referenceB.entityId);
    const rounds = process.env.TAU_REPLICA_CONTENT_STRESS === "1" ? 64 : 1;
    const leftInputs = Array.from(
      { length: rounds },
      (_, index) => `【离线A${String(index).padStart(3, "0")}】`
    );
    const rightInputs = Array.from(
      { length: rounds },
      (_, index) => `【离线B${String(index).padStart(3, "0")}】`
    );
    for (let index = 0; index < rounds; index++)
      await Promise.all([
        appendText(a.page, aEditor, leftInputs[index]),
        appendText(b.page, bEditor, rightInputs[index]),
      ]);
    relay = await startLocalReplicaRelay({
      database: relayFile,
      port: relayPort,
      token: relayToken,
    });
    relayClosed = false;
    for (const editor of [aEditor, bEditor]) {
      await expect(editor).toContainText(leftInputs[rounds - 1], { timeout: 30000 });
      await expect(editor).toContainText(rightInputs[rounds - 1], { timeout: 30000 });
      const text = await editor.innerText();
      for (const input of [...leftInputs, ...rightInputs])
        expect(text.split(input).length - 1).toBe(1);
    }
    await expect
      .poll(() => invoke(b.page, "whiteboard-document:resolve-entity", "data.db", referenceA), {
        timeout: 30000,
      })
      .toBe(cardB.id);
    await expect
      .poll(() => invoke(a.page, "whiteboard-document:resolve-entity", "data.db", referenceB), {
        timeout: 30000,
      })
      .toBe(cardA.id);
    await bEditor.click();
    await b.page.keyboard.press("Control+End");
    await b.page.keyboard.press("Control+Z");
    await expect(bEditor).not.toContainText(rightInputs[rounds - 1], { timeout: 15000 });
    for (const input of leftInputs) await expect(bEditor).toContainText(input);
    await expect(aEditor).not.toContainText(rightInputs[rounds - 1], { timeout: 30000 });
    await b.page.keyboard.press("Control+Shift+Z");
    await expect(aEditor).toContainText(rightInputs[rounds - 1], { timeout: 30000 });
    await relay.close();
    relayClosed = true;
    await b.application.close();
    applications.splice(applications.indexOf(b.application), 1);
    const reopened = await launch(folders[1], relayUrl, true, tables);
    const reopenedEditor = await openEditor(reopened.page, composed);
    for (const input of [...leftInputs, ...rightInputs])
      await expect(reopenedEditor).toContainText(input);
    await appendText(reopened.page, reopenedEditor, "-重开后");
    relay = await startLocalReplicaRelay({
      database: relayFile,
      port: relayPort,
      token: relayToken,
    });
    relayClosed = false;
    await expect(aEditor).toContainText("-重开后", { timeout: 30000 });
    await expect.poll(async () => await aEditor.innerText()).toBe(await reopenedEditor.innerText());
    await reopened.page.getByRole("button", { name: "文章", exact: true }).first().click();
    const sharedTitle = `共用正文-${randomUUID()}`;
    const sharedArticle = await invoke<{ id: number; contentId: number }>(
      a.page,
      "build-article-from-content",
      cardA.contentId,
      sharedTitle
    );
    await expect(
      reopened.page
        .getByText(sharedTitle, { exact: true })
        .and(reopened.page.locator(":visible"))
        .first()
    ).toBeVisible({ timeout: 30000 });
    await expect
      .poll(async () =>
        (await invoke<{ title: string }[]>(reopened.page, "get-all-articles")).some(
          article => article.title === sharedTitle
        )
      )
      .toBe(true);
    await reopened.page
      .getByRole("article")
      .filter({ hasText: sharedTitle })
      .and(reopened.page.locator(":visible"))
      .first()
      .click();
    const articleTitle = reopened.page.getByRole("textbox", { name: "文章标题", exact: true });
    await expect(articleTitle).toHaveValue(sharedTitle);
    await articleTitle.evaluate(element => {
      (window as unknown as { replicaArticleTitle: Element }).replicaArticleTitle = element;
    });
    const renamedTitle = `${sharedTitle}-更名`;
    await articleTitle.fill(renamedTitle);
    await appendText(a.page, aEditor, "-共用时继续编辑");
    const articleEditor = reopened.page
      .locator('[data-slate-editor="true"][contenteditable="true"]:visible')
      .first();
    await expect(articleEditor).toContainText("-共用时继续编辑", { timeout: 30000 });
    await expect(articleTitle).toHaveValue(renamedTitle);
    expect(
      await articleTitle.evaluate(
        element =>
          element === (window as unknown as { replicaArticleTitle: Element }).replicaArticleTitle
      )
    ).toBe(true);
    await expect
      .poll(async () => (await invoke<{ title: string }[]>(a.page, "get-all-articles"))[0]?.title, {
        timeout: 30000,
      })
      .toBe(renamedTitle);
    await reopened.page.getByRole("button", { name: "文章", exact: true }).first().click();
    await invoke(a.page, "delete-article", sharedArticle.id);
    await expect
      .poll(async () => (await invoke<unknown[]>(reopened.page, "get-all-articles")).length, {
        timeout: 30000,
      })
      .toBe(0);
    await expect(
      reopened.page.getByText(sharedTitle, { exact: true }).and(reopened.page.locator(":visible"))
    ).toHaveCount(0);
    const retainedEditor = await openEditor(reopened.page, composed);
    await appendText(a.page, aEditor, "-共用入口删除后");
    await expect(retainedEditor).toContainText("-共用入口删除后", { timeout: 30000 });
    await expect.poll(() => retainedEditor.innerText()).toBe(await aEditor.innerText());
    await openTodos(reopened.page);
    await reopened.page.getByRole("radio", { name: "按项目", exact: true }).click();
    const todoGroup = await invoke<{ id: number }>(a.page, "todo:create-group", {
      title: `正文项目-${randomUUID()}`,
    });
    const todoTitle = `正文任务-${randomUUID()}`;
    const todo = await invoke<{ id: number }>(a.page, "todo:create-item", {
      groupId: todoGroup.id,
      title: todoTitle,
    });
    await reopened.page
      .getByText(todoTitle, { exact: true })
      .and(reopened.page.locator(":visible"))
      .first()
      .click({ timeout: 30000 });
    await reopened.page
      .getByRole("button", { name: "添加描述…（/ 唤起块菜单）", exact: true })
      .click();
    const todoEditor = reopened.page
      .locator('[data-slate-editor="true"][contenteditable="true"]:visible')
      .first();
    const descriptionText = `待办描述-${randomUUID()}`;
    await todoEditor.click();
    await todoEditor.pressSequentially(descriptionText);
    await expect
      .poll(
        async () =>
          (
            await invoke<
              { title: string; descriptionContentId: number | null; descriptionContent: unknown }[]
            >(a.page, "todo:list-items-by-type", { type: "all" })
          ).find(item => item.title === todoTitle)?.descriptionContentId,
        { timeout: 30000 }
      )
      .toBeGreaterThan(0);
    await expect(todoEditor).toContainText(descriptionText);
    const todoTitleInput = reopened.page.getByRole("textbox", { name: "任务标题", exact: true });
    const draftTitle = `${todoTitle}-本机草稿`;
    await todoTitleInput.fill(draftTitle);
    await todoTitleInput.evaluate(element => {
      (window as unknown as { replicaTodoTitle: Element }).replicaTodoTitle = element;
    });
    await invoke(a.page, "todo:update-item", { id: todo.id, title: `${todoTitle}-远端` });
    await expect
      .poll(
        async () =>
          (
            await invoke<{ title: string }[]>(reopened.page, "todo:list-items-by-type", {
              type: "all",
            })
          )[0]?.title
      )
      .toBe(`${todoTitle}-远端`);
    await expect(todoTitleInput).toHaveValue(draftTitle);
    expect(
      await todoTitleInput.evaluate(
        element => element === (window as unknown as { replicaTodoTitle: Element }).replicaTodoTitle
      )
    ).toBe(true);
    await todoTitleInput.press("Enter");
    await expect
      .poll(
        async () =>
          (await invoke<{ title: string }[]>(a.page, "todo:list-items-by-type", { type: "all" }))[0]
            ?.title
      )
      .toBe(draftTitle);
    await openTodos(a.page);
    await a.page.getByRole("radio", { name: "按项目", exact: true }).click();
    await a.page
      .getByText(draftTitle, { exact: true })
      .and(a.page.locator(":visible"))
      .first()
      .click();
    const sourceTodoEditor = a.page
      .locator('[data-slate-editor="true"][contenteditable="true"]:visible')
      .first();
    await expect(sourceTodoEditor).toContainText(descriptionText);
    await appendText(a.page, sourceTodoEditor, "-描述继续编辑");
    await expect(todoEditor).toContainText("-描述继续编辑", { timeout: 30000 });
    await invoke(a.page, "todoNote:attachExisting", {
      todoId: todo.id,
      contentId: cardA.contentId,
      title: "共用卡片材料",
      type: "card",
    });
    await expect(
      reopened.page
        .getByText("共用卡片材料", { exact: true })
        .and(reopened.page.locator(":visible"))
    ).toBeVisible({ timeout: 30000 });
    await invoke(a.page, "todo:delete-item-cascade", { id: todo.id });
    await expect
      .poll(
        async () =>
          (await invoke<unknown[]>(reopened.page, "todo:list-items-by-type", { type: "all" }))
            .length
      )
      .toBe(0);
    const finalSourceEditor = await openEditor(a.page, composed);
    const finalReceiverEditor = await openEditor(reopened.page, composed);
    await appendText(a.page, finalSourceEditor, "-待办入口删除后");
    await expect(finalReceiverEditor).toContainText("-待办入口删除后", { timeout: 30000 });
    await expect
      .poll(() => finalReceiverEditor.innerText())
      .toBe(await finalSourceEditor.innerText());
    const finalSessions = await Promise.all([
      openContent(a.page, cardA),
      openContent(reopened.page, cardB),
    ]);
    type HistoryVersion = {
      sequence: number;
      versionKey: string;
      operationId: string;
      actorName: string;
      kind: string;
    };
    const histories = await Promise.all(
      [a.page, reopened.page].map(async (page, index) => {
        await expect
          .poll(
            async () => {
              const status = await invoke<{ phase: string }>(
                page,
                "database-replica:status",
                "data.db"
              );
              return status.phase;
            },
            { timeout: 30000 }
          )
          .toBe("idle");
        return invoke<HistoryVersion[]>(
          page,
          "local-content:history-list",
          finalSessions[index].documentId
        );
      })
    );
    await expect
      .poll(
        async () => {
          const versions = await invoke<HistoryVersion[]>(
            reopened.page,
            "local-content:history-list",
            finalSessions[1].documentId
          );
          return versions.map(version => version.versionKey).sort();
        },
        { timeout: 30000 }
      )
      .toEqual(histories[0].map(version => version.versionKey).sort());
    expect(histories[0].some(version => version.kind === "edit")).toBe(true);
    expect(histories.flat().some(version => version.operationId.startsWith("replica:"))).toBe(
      false
    );
    for (const [index, page] of [a.page, reopened.page].entries()) {
      const versions = await invoke<HistoryVersion[]>(
        page,
        "local-content:history-list",
        finalSessions[index].documentId
      );
      for (const version of versions.filter(version => version.kind === "edit").slice(0, 3)) {
        const preview = await invoke<{ entry: HistoryVersion; value: { content: unknown[] } }>(
          page,
          "local-content:history-preview",
          finalSessions[index].documentId,
          version.sequence
        );
        expect(preview.entry.versionKey).toBe(version.versionKey);
        expect(preview.value.content.length).toBeGreaterThan(0);
      }
    }
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          realProductionEntry: true,
          originatedFromRealCardForm: true,
          offlineInputActions: rounds * 2,
          inputRoundsPerActor: rounds,
          actualSlateEditors: true,
          automaticBidirectionalContentMerge: true,
          receiverEditorNodeFocusAndConnectionPreserved: true,
          receiverSelectionPreserved: true,
          chromiumCompositionPreservedConcurrentRemoteInput: true,
          concurrentEntityAliasesResolvedOnBothDevices: true,
          sharedArticleCreatedAndDeletedWithoutDeletingBody: true,
          articleTitleDraftAndInputNodePreservedDuringRemoteBodyUpdate: true,
          sharedArticleTitleRenameReplicated: true,
          todoDescriptionCreatedAtomicallyAndEditedInPlace: true,
          todoTitleDraftPreservedDuringRemoteRename: true,
          todoSharedCardLinkReleasedWithoutDeletingCard: true,
          entityReferences: [referenceA, referenceB],
          offlineConcurrentInputsPreserved: true,
          undoPreservedOtherActorInput: true,
          redoReplicated: true,
          trueSourceHistoryReplicatedAndPreviewed: true,
          offlineRestartRecovery: true,
          text: await finalSourceEditor.innerText(),
          scope: tables,
          operatingSystemImeVerified: false,
          fullGoalComplete: false,
        },
        null,
        2
      )
    );
  } finally {
    for (const application of applications.splice(0)) {
      await application
        .windows()[0]
        ?.evaluate(() =>
          (
            window as unknown as { electron: { invoke(channel: string): Promise<unknown> } }
          ).electron.invoke("close-all-database")
        )
        .catch(() => undefined);
      await application.close().catch(() => undefined);
    }
    if (!relayClosed) await relay.close();
  }
});

test("真实白板双实例原位合入、离线输入和重开保留画布与撤销", async () => {
  test.setTimeout(process.env.TAU_REPLICA_WHITEBOARD_STRESS === "1" ? 480000 : 240000);
  const directory = resolve(desktop, "../../output/replica-desktop-whiteboard-live", randomUUID());
  mkdirSync(directory, { recursive: true });
  const relayFile = join(directory, "relay.db");
  let relay = await startLocalReplicaRelay({ database: relayFile }),
    relayClosed = false;
  const url = relay.url,
    token = relay.token,
    port = Number(new URL(url).port),
    source = randomUUID(),
    epoch = randomUUID();
  const tables = [
      "entity_identities",
      "library_identity",
      "white_board_contents",
      "white_boards",
      "whiteboard_documents",
    ],
    folders = [join(directory, "a"), join(directory, "b")];
  for (const [index, folder] of folders.entries()) {
    const appDirectory = join(folder, "home/.editor");
    mkdirSync(appDirectory, { recursive: true });
    writeFileSync(
      join(appDirectory, "setting.json"),
      JSON.stringify({
        language: "zh-CN",
        database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
        sync: { autoSyncEnabled: false },
      })
    );
    writeFileSync(
      join(appDirectory, "replica-validation.json"),
      JSON.stringify({
        database: "data.db",
        profile: "basic-boards",
        tables,
        source,
        epoch,
        actor: `board-${index}`,
        join: index === 1,
        url,
        token,
      })
    );
  }
  const openList = async (page: Page) => {
    const onboarding = page.getByRole("button", { name: "先全部打开", exact: true });
    if (await onboarding.isVisible()) await onboarding.click();
    await page.getByRole("button", { name: "白板", exact: true }).first().click();
  };
  const openCanvas = async (page: Page, title: string) => {
    await openList(page);
    await page
      .locator("article[data-whiteboard-id]")
      .filter({ hasText: title })
      .first()
      .click({ timeout: 30000 });
    const root = page.locator("[data-whiteboard-root]:visible").first(),
      container = root.locator("#rich-text-container-sync-text");
    await expect(container).toContainText("板内同步", { timeout: 30000 });
    await root.getByRole("button", { name: "切换指针模式" }).click();
    await page.getByRole("menuitemradio", { name: "文本", exact: true }).click();
    await container.click({ position: { x: 35, y: 10 } });
    const editor = container.locator('[contenteditable="true"]').first();
    await expect(editor).toBeFocused();
    return { root, editor };
  };
  const append = async (page: Page, editor: ReturnType<Page["locator"]>, text: string) => {
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(text);
  };
  try {
    const a = await launch(folders[0], url, false, tables),
      b = await launch(folders[1], url, false, tables),
      title = `白板同步-${randomUUID()}`;
    await openList(a.page);
    await openList(b.page);
    await a.page.getByRole("button", { name: "新建白板", exact: true }).first().click();
    const dialog = a.page.getByRole("dialog", { name: "新建白板", exact: true });
    await dialog.getByRole("textbox", { name: "标题", exact: true }).fill(title);
    await dialog.getByRole("button", { name: "创建并打开", exact: true }).click();
    await expect(dialog).toHaveAttribute("data-state", "closed", { timeout: 30000 });
    const boards = await invoke<
        { id: number; title: string; documentId: string; whiteboardContentIds: number[] }[]
      >(a.page, "get-all-white-boards"),
      created = boards.find(board => board.title === title);
    if (!created) throw new Error("实际表单未建立白板");
    const opened = await a.page.evaluate(async contentId => {
      const value = await window.electron.invoke<WhiteboardDocumentOpen>(
        "whiteboard-document:open",
        "data.db",
        contentId,
        "seed-view"
      );
      return { ...value, state: Array.from(value.state) };
    }, created.whiteboardContentIds[0]);
    const doc = new Y.Doc({ gc: false }),
      model = new WhiteboardModel(doc);
    let update: number[];
    try {
      Y.applyUpdate(doc, Uint8Array.from(opened.state));
      const vector = Y.encodeStateVector(doc),
        types = await prepareBuiltinWhiteboardTypes(),
        paragraph = await prepareContentContract("tau.paragraph", {
          type: "paragraph",
          dataVersion: 1,
          kind: "block",
        }),
        contract = types.prepared.find(entry => entry.id === types.types.richtext.contractId);
      if (!contract) throw new Error("富文本契约缺失");
      await model.installContracts({
        [paragraph.id]: paragraph.contract,
        [contract.id]: contract.contract,
      });
      model.submit(
        [
          {
            type: "create",
            id: "sync-text",
            parent: { kind: "page", id: opened.pageId },
            contractId: contract.id,
            geometry: { x: 60, y: 60, width: 520, height: 60, rotation: 0 },
            data: { maxWidth: 520, maxHeight: 60, resized: true, readonly: false },
            body: [
              {
                type: "paragraph",
                tauContract: paragraph.id,
                children: [{ type: "formatted", text: "板内同步" }],
              },
            ],
          },
        ],
        "seed"
      );
      update = Array.from(Y.encodeStateAsUpdate(doc, vector));
    } finally {
      model.dispose();
      doc.destroy();
    }
    await a.page.evaluate(
      ({ leaseId, update }) =>
        window.electron.invoke(
          "whiteboard-document:append",
          leaseId,
          "seed-richtext",
          Uint8Array.from(update)
        ),
      { leaseId: opened.leaseId, update }
    );
    await invoke(a.page, "whiteboard-document:release", opened.leaseId);
    await expect(
      b.page.locator("article[data-whiteboard-id]").filter({ hasText: title })
    ).toHaveCount(1, { timeout: 30000 });
    await openList(a.page);
    const left = await openCanvas(a.page, title),
      right = await openCanvas(b.page, title);
    const connection = await invoke<{ connectionId: string }>(
      b.page,
      "create-or-connect-database",
      "data.db",
      false,
      "normal"
    );
    await right.editor.click();
    await b.page.keyboard.press("Control+Home");
    await b.page.keyboard.press("ArrowRight");
    const selection = await b.page.evaluate(() => ({
      anchor: window.getSelection()?.anchorOffset,
      focus: window.getSelection()?.focusOffset,
    }));
    await right.root.evaluate(element => {
      (window as unknown as { replicaBoardRoot: Element }).replicaBoardRoot = element;
    });
    await right.editor.evaluate(element => {
      (window as unknown as { replicaBoardEditor: Element }).replicaBoardEditor = element;
    });
    await append(a.page, left.editor, "-电脑A");
    await expect(right.editor).toContainText("-电脑A", { timeout: 30000 });
    expect(
      await right.root.evaluate(
        element => element === (window as unknown as { replicaBoardRoot: Element }).replicaBoardRoot
      )
    ).toBe(true);
    expect(
      await right.editor.evaluate(
        element =>
          element === (window as unknown as { replicaBoardEditor: Element }).replicaBoardEditor &&
          element.contains(document.activeElement)
      )
    ).toBe(true);
    expect(
      await b.page.evaluate(() => ({
        anchor: window.getSelection()?.anchorOffset,
        focus: window.getSelection()?.focusOffset,
      }))
    ).toEqual(selection);
    expect(
      await invoke(b.page, "create-or-connect-database", "data.db", false, "normal")
    ).toMatchObject({ connectionId: connection.connectionId });
    await relay.close();
    relayClosed = true;
    await expect
      .poll(() => invoke(b.page, "database-replica:status", "data.db"))
      .toMatchObject({ phase: "error" });
    const rounds = process.env.TAU_REPLICA_WHITEBOARD_STRESS === "1" ? 64 : 2,
      inputsA = Array.from({ length: rounds }, (_, index) => `【白板A${index}】`),
      inputsB = Array.from({ length: rounds }, (_, index) => `【白板B${index}】`);
    for (let index = 0; index < rounds; index++)
      await Promise.all([
        append(a.page, left.editor, inputsA[index]),
        append(b.page, right.editor, inputsB[index]),
      ]);
    relay = await startLocalReplicaRelay({ database: relayFile, port, token });
    relayClosed = false;
    for (const editor of [left.editor, right.editor]) {
      await expect(editor).toContainText(inputsA.at(-1) ?? "", { timeout: 30000 });
      await expect(editor).toContainText(inputsB.at(-1) ?? "", { timeout: 30000 });
      const text = await editor.innerText();
      for (const marker of [...inputsA, ...inputsB]) expect(text.split(marker).length - 1).toBe(1);
    }
    await left.editor.click();
    await a.page.keyboard.press("Control+End");
    await a.page.keyboard.press("Control+z");
    await expect(left.editor).not.toContainText(inputsA.at(-1) ?? "", { timeout: 30000 });
    await expect(left.editor).toContainText(inputsB.at(-1) ?? "");
    await a.page.keyboard.press("Control+y");
    await expect(right.editor).toContainText(inputsA.at(-1) ?? "", { timeout: 30000 });
    await relay.close();
    relayClosed = true;
    await invoke(b.page, "close-all-database");
    await b.application.close();
    applications.splice(applications.indexOf(b.application), 1);
    const restarted = await launch(folders[1], url, true, tables),
      resumed = await openCanvas(restarted.page, title);
    await expect(resumed.editor).toContainText(inputsB.at(-1) ?? "");
    relay = await startLocalReplicaRelay({ database: relayFile, port, token });
    relayClosed = false;
    await append(a.page, left.editor, "-重开后继续");
    await expect(resumed.editor).toContainText("-重开后继续", { timeout: 30000 });
    await expect.poll(() => resumed.editor.innerText()).toBe(await left.editor.innerText());
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          realProductionEntry: true,
          createdFromRealWhiteboardForm: true,
          actualCanvasAndRichtext: true,
          receiverRootEditorFocusSelectionAndConnectionPreserved: true,
          offlineInputActions: rounds * 2,
          undoKeptRemoteInput: true,
          redoReplicated: true,
          offlineRestartRecovery: true,
          text: await left.editor.innerText(),
          scope: tables,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  } finally {
    for (const application of applications.splice(0)) {
      await application
        .windows()[0]
        ?.evaluate(() => window.electron.invoke("close-all-database"))
        .catch(() => undefined);
      await application.close().catch(() => undefined);
    }
    if (!relayClosed) await relay.close();
  }
});

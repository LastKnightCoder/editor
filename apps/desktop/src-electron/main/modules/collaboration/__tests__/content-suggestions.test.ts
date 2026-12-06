// @vitest-environment node
/** 逐条建议的状态迁移：两个视图并发处理时先到先得，一条过期不拖累其他条，撤销按倒序。 */
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import schema from "@tau/db-schema/schema/content-agent.sql?raw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  captureScopedTextEdit,
  NodeTree,
  type ScopedContentEdit,
  type ScopedContentSubmission,
} from "@tau/collaboration";
import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import type { ContentSuggestionBatch } from "@/types/content-suggestion";
import { createContentAgentCommands } from "../../content-runtime/agent/commands";
import type { ContentAgent } from "../../content-runtime/agent";
import { executeDatabaseCommand } from "../../database-command";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { perfDiagnostics } from "../../perf-record";

vi.mock("../../database-notifications", () => ({ broadcastDatabaseChange: vi.fn() }));
const { ContentSuggestionStore } = await import("../../content-runtime/agent/content-suggestions");
const { ContentSuggestionService } = await import("../../content-runtime/agent/suggestion-service");

const edit = (id: string): ScopedContentEdit => ({
  kind: "text",
  id,
  blockId: "b1",
  start: "{}",
  end: "{}",
  expected: [{ text: id, marks: {} }],
  text: `${id}!`,
});
const batch = (proposalId: string, ids: string[]): ContentSuggestionBatch => ({
  proposalId,
  conversationKey: "chat",
  agentLabel: "校对",
  baseline: { documentId: "doc", baselineId: "base", epoch: 1 },
  items: ids.map(id => ({ edit: edit(id), beforeText: id, afterText: `${id}!` })),
});

let db: Database.Database;
let main: Database.Database;
let directory: string;
let calls: ScopedContentSubmission[];
let apply: (request: ScopedContentSubmission) => Promise<unknown>;
let service: InstanceType<typeof ContentSuggestionService>;

beforeEach(() => {
  db = new Database(":memory:");
  db.exec(schema);
  // 服务按主库文件名区分资料库
  directory = mkdtempSync(join(tmpdir(), "tau-suggestions-"));
  main = new Database(join(directory, "library.db"));
  calls = [];
  apply = async request => ({
    status: "committed",
    inverse: { edits: [{ ...request.scope.edits[0], id: `${request.scope.edits[0].id}-inv` }] },
  });
  service = new ContentSuggestionService(
    new ContentSuggestionStore(db),
    async (_db, _id, request) => {
      calls.push(request);
      return apply(request) as never;
    }
  );
});

afterEach(() => {
  main.close();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

it("按条接受：一条原文已变只让这一条过期", async () => {
  const [a, b] = service.create(main, 7, batch("p1", ["a", "b"]));
  apply = async request =>
    request.scope.edits[0].id === "b"
      ? { status: "conflict", conflicts: [{ opId: "b" }] }
      : { status: "committed", inverse: { edits: [edit("a-inv")] } };
  const outcomes = await service.accept(main, 7, [a.id, b.id]);
  expect(outcomes.map(o => o.status)).toEqual(["accepted", "expired"]);
  const listed = service.list(main, { proposalId: "p1" });
  expect(listed.map(item => item.status)).toEqual(["accepted", "expired"]);
  expect(listed[0].applied?.id).toBe("a-inv");
  // 每条用自己的操作身份提交，重送时复用原回执
  expect(calls.map(call => call.operationId)).toEqual([a.id, b.id]);
});

it("两个视图同时处理：先退回的生效，后到的接受不再提交", async () => {
  const [a] = service.create(main, 7, batch("p1", ["a"]));
  expect(service.reject(main, 7, [a.id], "保留原句")).toEqual([a.id]);
  expect(await service.accept(main, 7, [a.id])).toEqual([]);
  expect(calls).toHaveLength(0);
  expect(service.list(main, { proposalId: "p1" })[0]).toMatchObject({
    status: "rejected",
    feedback: "保留原句",
  });
});

it("建议命令按需取得 Agent 并异步分派，省略反馈时忽略尾部命令上下文", async () => {
  const [withoutFeedback, withFeedback, accepted] = service.create(
    main,
    7,
    batch("ipc", ["a", "b", "c"])
  );
  const getAgent = vi.fn(async () => {
    expect(main.inTransaction).toBe(false);
    return { suggestions: service } as ContentAgent;
  });
  const commands = createContentAgentCommands(getAgent);
  expect(getAgent).not.toHaveBeenCalled();
  const ctx = { broadcastOthers: vi.fn(), broadcastAll: vi.fn() };
  await expect(
    executeDatabaseCommand(
      main,
      commands["content:suggestions-reject"],
      main,
      7,
      [withoutFeedback.id],
      ctx
    )
  ).resolves.toEqual([withoutFeedback.id]);
  await expect(
    executeDatabaseCommand(
      main,
      commands["content:suggestions-reject"],
      main,
      7,
      [withFeedback.id],
      "保留原句"
    )
  ).resolves.toEqual([withFeedback.id]);
  await expect(
    executeDatabaseCommand(
      main,
      commands["content:suggestions-accept"],
      main,
      7,
      [accepted.id],
      ctx
    )
  ).resolves.toEqual([expect.objectContaining({ id: accepted.id, status: "accepted" })]);
  expect(service.list(main, { proposalId: "ipc" })).toEqual([
    expect.objectContaining({ id: withoutFeedback.id, status: "rejected" }),
    expect.objectContaining({ id: withFeedback.id, status: "rejected", feedback: "保留原句" }),
    expect.objectContaining({ id: accepted.id, status: "accepted" }),
  ]);
  expect(getAgent).toHaveBeenCalledTimes(3);
});

it("提交结果未确认时保持 applying，可按原身份重送", async () => {
  const [a] = service.create(main, 7, batch("p1", ["a"]));
  apply = async () => ({ status: "pending" });
  expect((await service.accept(main, 7, [a.id]))[0].status).toBe("applying");
  expect(service.reject(main, 7, [a.id])).toEqual([]);
  apply = async request => ({ status: "committed", inverse: { edits: [request.scope.edits[0]] } });
  expect((await service.accept(main, 7, [a.id]))[0].status).toBe("accepted");
  expect(calls.map(call => call.operationId)).toEqual([a.id, a.id]);
});

it("同一对话的新提案替换旧的待处理建议，正文只列出当前的", () => {
  service.create(main, 7, batch("p1", ["a"]));
  service.create(main, 7, batch("p2", ["b"]));
  expect(service.list(main, { proposalId: "p1" })[0].status).toBe("superseded");
  expect(service.list(main, { contentId: 7 }).map(item => item.proposalId)).toEqual(["p2"]);
});

it("按建议 ID 定位历史改动，严格限定原资料库与正文", async () => {
  const [item] = service.create(main, 7, batch("history", ["a"]));
  await service.accept(main, 7, [item.id]);
  db.prepare("UPDATE content_suggestions SET updated_at=? WHERE id=?").run(
    Date.now() - 2 * 24 * 60 * 60 * 1000,
    item.id
  );
  expect(service.list(main, { contentId: 7 })).toEqual([]);
  const query = { contentId: 7, suggestionId: item.id };
  expect(service.list(main, query)).toMatchObject([{ id: item.id, status: "accepted" }]);
  expect(service.list(main, { ...query, contentId: 8 })).toEqual([]);
  expect(new ContentSuggestionStore(db).list("other-library", query)).toEqual([]);
});

it("撤销按倒序提交逆操作，冲突的条目保持已接受", async () => {
  const [a, b] = service.create(main, 7, batch("p1", ["a", "b"]));
  await service.accept(main, 7, [a.id, b.id]);
  calls = [];
  apply = async request =>
    request.operationId === `${a.id}-undo`
      ? { status: "conflict", conflicts: [{ opId: "a" }] }
      : { status: "committed" };
  const outcomes = await service.undo(main, 7, [a.id, b.id]);
  expect(calls.map(call => call.operationId)).toEqual([`${b.id}-undo`, `${a.id}-undo`]);
  expect(outcomes.map(o => o.status)).toEqual(["undone", "accepted"]);
  expect(service.list(main, { proposalId: "p1" }).map(item => item.status)).toEqual([
    "accepted",
    "undone",
  ]);
});

it("按当前正文校验：原文被改的待处理建议过期，其余照常；正文换代后旧建议全部过期", async () => {
  const document = (baselineId: string, epoch: number) =>
    createTestDocument(
      {
        title: "离线优先",
        bannerBg: "",
        bannerPosition: "center",
        content: [
          { type: "paragraph", collabId: "p1", children: [{ text: "任何顺序合并" }] },
          { type: "paragraph", collabId: "p2", children: [{ text: "到 2025 年才支持" }] },
        ],
      },
      { documentId: "doc", baselineId, epoch }
    );
  const current = await document("base", 1);
  const tree = new NodeTree(current);
  try {
    service.create(main, 7, {
      ...batch("p1", []),
      items: [
        {
          edit: captureScopedTextEdit(tree, "keep", "p1", 0, 4, "以任意顺序"),
          beforeText: "任何顺序",
          afterText: "以任意顺序",
        },
        {
          edit: captureScopedTextEdit(tree, "stale", "p2", 0, 6, "在 2025 年 8 月"),
          beforeText: "到 2025",
          afterText: "在 2025 年 8 月",
        },
      ],
    });
    // 用户在第二条建议的原文里加了字，第一条不受影响
    tree.insertText("p2", 1, "中", null);
    service.validate("library", 7, current);
    expect(service.list(main, { proposalId: "p1" }).map(item => item.status)).toEqual([
      "pending",
      "expired",
    ]);
    service.validate("library", 7, await document("next", 2));
    expect(service.list(main, { proposalId: "p1" }).map(item => item.status)).toEqual([
      "expired",
      "expired",
    ]);
  } finally {
    tree.dispose();
  }
});

it("原文发生变化时过期锚定提问，迟到的回答不能接到旧问题", async () => {
  const doc = await createTestDocument(
    {
      title: "",
      bannerBg: "",
      bannerPosition: "center",
      content: [{ type: "paragraph", collabId: "p1", children: [{ text: "原句后文" }] }],
    },
    batch("p", []).baseline
  );
  const tree = new NodeTree(doc);
  try {
    const question = service.createQuestion(main, 7, {
      proposalId: "q",
      conversationKey: "chat",
      baseline: batch("q", []).baseline,
      anchor: captureScopedTextEdit(tree, "q", "p1", 0, 2, "原句"),
      quote: "原句",
      question: "要保留这句话吗？",
      options: [],
    });
    tree.insertText("p1", 1, "新", null);
    service.validate("library", 7, doc);
    expect(service.list(main, { proposalId: "q" })[0].status).toBe("expired");
    expect(service.answer(main, 7, question.id, "保留")).toBe(false);
  } finally {
    tree.dispose();
    doc.destroy();
  }
});

it("列表、锚点和身份查询不读取各自不需要的大字段", async () => {
  const store = new ContentSuggestionStore(db);
  const [accepted, pending] = service.create(main, 7, batch("projected", ["first", "second"]));
  await service.accept(main, 7, [accepted.id]);
  const protectedFields = new Set(["contracts"]);
  const largeFields = new Set([
    "contracts",
    "before_text",
    "after_text",
    "inverse",
    "reason",
    "options",
    "feedback",
    "error",
  ]);
  const columns = db.prepare("PRAGMA table_info(content_suggestions)").all() as { name: string }[];
  // 误读大字段时由 SQLite 立即报错，避免只验证返回值已丢弃这些字段。
  db.function("guard_suggestion_field", (column: string, value: string | null) => {
    if (protectedFields.has(column)) throw new Error(`不应读取 ${column}`);
    return value;
  });
  db.exec("ALTER TABLE content_suggestions RENAME TO stored_suggestions");
  db.exec(
    `CREATE VIEW content_suggestions AS SELECT ${columns
      .map(({ name }) =>
        largeFields.has(name) ? `guard_suggestion_field('${name}',${name}) AS ${name}` : name
      )
      .join(",")} FROM stored_suggestions`
  );

  expect(store.list("library", { proposalId: "projected" }).map(item => item.id)).toEqual([
    accepted.id,
    pending.id,
  ]);
  expect(store.list("library", { contentId: 7 }).map(item => item.id)).toEqual([
    accepted.id,
    pending.id,
  ]);
  expect(store.list("library", { contentId: 7, suggestionId: accepted.id })[0]).toMatchObject({
    id: accepted.id,
    status: "accepted",
    applied: { kind: "text" },
  });
  expect(store.suggestion(pending.id)).toMatchObject({ id: pending.id, status: "pending" });

  for (const field of largeFields) protectedFields.add(field);
  expect(store.pendingAnchors("library", 7).map(row => row.id)).toEqual([pending.id]);
  expect(store.row(pending.id)).toMatchObject({ proposal_id: "projected", status: "pending" });
  protectedFields.delete("inverse");
  expect(store.undoable("library", [accepted.id]).map(row => row.id)).toEqual([accepted.id]);
});

it("同次认领复用相同契约，仍分别保留不同契约并在下次认领时重新读取", async () => {
  const first = await prepareContentContract("test.first", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const second = await prepareContentContract("test.second", {
    type: "paragraph",
    dataVersion: 2,
    kind: "block",
  });
  const firstContracts = { [first.id]: first.contract };
  const secondContracts = { [second.id]: second.contract };
  const input = { ...batch("contracts", ["a", "b", "c"]), contracts: firstContracts };
  service.create(main, 7, input);
  db.prepare("UPDATE content_suggestions SET contracts=? WHERE id=?").run(
    JSON.stringify(secondContracts),
    "contracts.2"
  );
  const store = new ContentSuggestionStore(db);
  const [a, b, c] = store.claim("library", ["contracts.0", "contracts.1", "contracts.2"], 7);
  expect(a.contracts).toEqual(firstContracts);
  expect(b.contracts).toBe(a.contracts);
  expect(c.contracts).toEqual(secondContracts);
  expect(c.contracts).not.toBe(a.contracts);

  db.prepare("UPDATE content_suggestions SET contracts=? WHERE id=?").run(
    JSON.stringify(secondContracts),
    "contracts.0"
  );
  expect(store.claim("library", ["contracts.0"], 7)[0].contracts).toEqual(secondContracts);
});

it("建议阶段保留资源和载荷规模、失败状态，诊断不包含建议正文", async () => {
  const before = perfDiagnostics.snapshot().events.at(-1)?.id ?? 0;
  const privateText = "仅属于建议正文的私有内容";
  const contract = await prepareContentContract("test.diagnostics", {
    type: "paragraph",
    dataVersion: 1,
    kind: "block",
  });
  const input = {
    ...batch("diagnostics", [privateText]),
    contracts: { [contract.id]: contract.contract },
  };
  const items = service.create(main, 7, input);
  service.list(main, { contentId: 7 });
  await service.accept(
    main,
    7,
    items.map(item => item.id)
  );
  expect(() => service.create(main, 7, input)).toThrow();
  const [broken] = service.create(main, 7, { ...input, proposalId: "broken-contracts" });
  db.prepare("UPDATE content_suggestions SET contracts=? WHERE id=?").run("{", broken.id);
  await expect(service.accept(main, 7, [broken.id])).rejects.toThrow();

  const events = perfDiagnostics.snapshot().events.filter(event => event.id > before);
  for (const stage of ["create", "read", "claim", "accept"]) {
    const samples = events.filter(event => event.label === `content.suggestions.${stage}`);
    expect(samples.some(event => event.kind === "stage-start")).toBe(true);
    expect(samples.find(event => event.kind === "stage" && event.status === "ok")).toMatchObject({
      values: {
        count: input.items.length,
        bytes: expect.any(Number),
        rssMB: expect.any(Number),
        usedMB: expect.any(Number),
        externalMB: expect.any(Number),
        arrayBuffersMB: expect.any(Number),
      },
    });
  }
  const claim = events.find(
    event => event.label === "content.suggestions.claim" && event.kind === "stage"
  );
  expect(claim).toMatchObject({
    values: { contractCount: 1, contractBytes: Buffer.byteLength(JSON.stringify(input.contracts)) },
  });
  expect(
    events.some(event => event.label === "content.suggestions.create" && event.status === "error")
  ).toBe(true);
  expect(
    events.some(event => event.label === "content.suggestions.accept" && event.status === "error")
  ).toBe(true);
  expect(JSON.stringify(events)).not.toContain(privateText);
});

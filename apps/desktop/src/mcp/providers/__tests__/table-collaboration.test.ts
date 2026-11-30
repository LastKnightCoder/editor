import { resetAfterEach } from "../../../../src-electron/main/modules/collaboration/__tests__/manager-node-document.mocks";
import { openContentToolHost } from "./content-edit-tool-host";
import {
  initial,
  children,
  row,
  cell,
  leaf,
  read,
  colorRequest,
  textRequest,
  apply,
  applied,
  expired,
  saved,
  undo,
  type Host,
  type Nodes,
} from "./table-collaboration-fixtures";
import { createServer } from "../../../../../collaboration-server/src/server";
import { afterEach, expect, it, vi } from "vitest";
import { Transforms, type Editor } from "slate";
import {
  deleteColumns,
  deleteRows,
  insertRows,
  mergeCells,
  moveRow,
  setRowColor,
  splitCells,
  type TableElement,
} from "@tau/editor/extensions/table";
import { decodeTauMarkdown, encodeTauMarkdown } from "@tau/markdown";
import { NodeTree, readNodeDocument, type ContentNode } from "@tau/collaboration";
import * as Y from "yjs";
import { desktopMarkdown } from "@/utils/markdown";
import { useContentEditReviewStore } from "@/services/content-editing/proposal-store";
import { must } from "../../../../src-electron/main/test-support";

const { ipc } = vi.hoisted(() => {
  const ipc = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { platform: "win32", invoke: ipc, on: vi.fn(), off: vi.fn(), send: vi.fn() },
  });
  return { ipc };
});
afterEach(async () => {
  useContentEditReviewStore.setState({ proposals: {}, checkpoints: {} });
  await resetAfterEach();
});

interface HumanCase {
  name: string;
  edit(editor: Editor): void;
  expected(nodes: Nodes): void;
}
const humanCases: HumanCase[] = [
  {
    name: "单元格输入",
    edit: editor => Transforms.insertText(editor, "人", { at: { path: [1, 0, 0, 0], offset: 1 } }),
    expected: nodes => {
      leaf(nodes, 0, 0).text = "A人1";
    },
  },
  {
    name: "另一行改色",
    edit: editor => {
      expect(setRowColor(editor, [1], 2, 2, "red")).toBe(true);
    },
    expected: nodes => {
      row(nodes, 2).color = "red";
    },
  },
  {
    name: "移动整行",
    edit: editor => {
      expect(moveRow(editor, [1], 2, 0)).toBe(true);
    },
    expected: nodes => {
      const rows = children(nodes[1]);
      rows.unshift(...rows.splice(2, 1));
    },
  },
  {
    name: "删除其他行",
    edit: editor => {
      expect(deleteRows(editor, [1], 0)).toBe(true);
    },
    expected: nodes => {
      children(nodes[1]).splice(0, 1);
    },
  },
  {
    name: "删除 Agent 目标行",
    edit: editor => {
      expect(deleteRows(editor, [1], 1)).toBe(true);
    },
    expected: nodes => {
      children(nodes[1]).splice(1, 1);
    },
  },
  {
    name: "横向合并单元格",
    edit: editor => {
      expect(mergeCells(editor, [1], { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 1 })).toBe(
        true
      );
    },
    expected: nodes => {
      leaf(nodes, 0, 0).text = "A1\nB1";
      cell(nodes, 0, 0).colSpan = 2;
      leaf(nodes, 0, 1).text = "";
    },
  },
  {
    name: "纵向合并单元格",
    edit: editor => {
      expect(mergeCells(editor, [1], { rowStart: 0, rowEnd: 1, colStart: 0, colEnd: 0 })).toBe(
        true
      );
    },
    expected: nodes => {
      leaf(nodes, 0, 0).text = "A1\nA2";
      cell(nodes, 0, 0).rowSpan = 2;
      leaf(nodes, 1, 0).text = "";
    },
  },
  {
    name: "删除首列",
    edit: editor => {
      expect(deleteColumns(editor, [1], 0)).toBe(true);
    },
    expected: nodes => {
      for (const r of children(nodes[1])) children(r).splice(0, 1);
      nodes[1].align = ["right"];
    },
  },
];
it.each(humanCases)("人工先$name，旧快照改色被拒绝且重开保留人工完整结果", async scenario => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const request = await colorRequest(await read(host), 1, "orange");
    const expected = structuredClone(original);
    scenario.expected(expected);
    const human = await host.prepareHumanEdit(scenario.edit);
    expect(human.content).toEqual(expected);
    await human.commit();
    const result = await apply(host, request);
    expired(result);
    await saved(host, expected);
    expect(
      host.agent.suggestions.list(host.fixture.db, { proposalId: result.proposalId })
    ).toMatchObject([{ status: "expired" }]);
  } finally {
    host.stop();
  }
});
it.each(humanCases)("Agent 先改色，人工离线$name 后合入不复活已删除节点", async scenario => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const human = await host.prepareHumanEdit(scenario.edit);
    const request = await colorRequest(await read(host), 1, "orange");
    applied(await apply(host, request));
    const expected = structuredClone(original);
    row(expected, 1).color = "orange";
    scenario.expected(expected);
    await human.commit();
    await saved(host, expected);
  } finally {
    host.stop();
  }
});
it("两名 Agent 同时修改同表不相交文字，两个独立对话均落盘且可分别撤销", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
    const requests = await Promise.all([
      textRequest(host, a, "A1", "甲一", "甲"),
      textRequest(host, b, "B3", "乙三", "乙"),
    ]);
    const results = await Promise.all([
      apply(host, requests[0], "甲"),
      apply(host, requests[1], "乙"),
    ]);
    results.forEach(applied);
    const expected = structuredClone(original);
    leaf(expected, 0, 0).text = "甲一";
    leaf(expected, 2, 1).text = "乙三";
    await saved(host, expected);
    const suggestions = results.map(
      result => host.agent.suggestions.list(host.fixture.db, { proposalId: result.proposalId })[0]
    );
    expect(suggestions.map(item => item.agentId).sort()).toEqual(["乙", "甲"].sort());
    expect(new Set(suggestions.map(item => item.conversationKey)).size).toBe(2);
    await undo(host, results[0]);
    leaf(expected, 0, 0).text = "A1";
    await saved(host, expected);
    await undo(host, results[1]);
    await saved(host, original);
  } finally {
    host.stop();
  }
});
it.each(["同一行", "不同行"])(
  "两名 Agent 旧快照同时给%s改色，仅一个成功，重读后可以安全续改",
  async location => {
    const host = await openContentToolHost(initial(), ipc);
    try {
      const original = await host.current();
      const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
      const targetB = location === "同一行" ? 0 : 2;
      const requests = await Promise.all([
        colorRequest(a, 0, "red"),
        colorRequest(b, targetB, "orange"),
      ]);
      const results = await Promise.all([
        apply(host, requests[0], "甲"),
        apply(host, requests[1], "乙"),
      ]);
      const successful = results
        .map((result, index) => ({ result, index }))
        .filter(({ result }) => result.items?.[0]?.status === "accepted");
      expect(successful, JSON.stringify(results)).toHaveLength(1);
      const winner = successful[0].index;
      expired(results[1 - winner]);
      const expected = structuredClone(original);
      row(expected, winner === 0 ? 0 : targetB).color = winner === 0 ? "red" : "orange";
      await saved(host, expected);
      const loser = winner === 0 ? "乙" : "甲";
      const retry = await apply(
        host,
        await colorRequest(await read(host, loser), targetB, "yellow"),
        loser
      );
      applied(retry);
      row(expected, targetB).color = "yellow";
      await saved(host, expected);
    } finally {
      host.stop();
    }
  }
);
it("Agent 改色后人工改同一表格再撤销，过期逆操作不覆盖人工内容", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const expected = await host.current();
    const result = await apply(host, await colorRequest(await read(host), 1, "orange"));
    applied(result);
    row(expected, 1).color = "orange";
    await (
      await host.prepareHumanEdit(editor =>
        Transforms.insertText(editor, "续", { at: { path: [1, 0, 0, 0], offset: 2 } })
      )
    ).commit();
    leaf(expected, 0, 0).text = "A1续";
    await undo(host, result, "accepted");
    await saved(host, expected);
  } finally {
    host.stop();
  }
});
it("Agent 改色后人工只改表外，撤销保留表外输入", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const expected = await host.current();
    const result = await apply(host, await colorRequest(await read(host), 1, "orange"));
    applied(result);
    await (
      await host.prepareHumanEdit(editor =>
        Transforms.insertText(editor, "续", { at: { path: [2, 0], offset: 2 } })
      )
    ).commit();
    children(expected[2])[0].text = "后文续";
    await undo(host, result);
    await saved(host, expected);
  } finally {
    host.stop();
  }
});
it("人工新增行后旧全文回写被拒绝，原有身份、颜色和新行均保留", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const snapshot = await read(host);
    const replacement = decodeTauMarkdown(snapshot.markdown, { processor: desktopMarkdown });
    row(replacement.content as ContentNode[], 1).color = "orange";
    const human = await host.prepareHumanEdit(editor => {
      expect(insertRows(editor, [1], 1)).toBe(true);
    });
    const inserted = children(human.content[1])[1];
    expect(inserted).toMatchObject({
      type: "table-row",
      children: [
        { type: "table-cell", children: [{ text: "" }] },
        { type: "table-cell", children: [{ text: "" }] },
      ],
    });
    expect(inserted.color).toBeUndefined();
    const oldIds = new Set(children(original[1]).map(node => node.collabId));
    expect(oldIds.has(inserted.collabId)).toBe(false);
    const expected = structuredClone(original);
    children(expected[1]).splice(1, 0, inserted);
    expect(human.content).toEqual(expected);
    await human.commit();
    const result = await apply(host, {
      snapshotId: snapshot.snapshotId,
      operations: [
        {
          op: "replace",
          locator: { kind: "full-document" },
          text: encodeTauMarkdown(replacement.content, {
            processor: desktopMarkdown,
            metadata: replacement.metadata,
          }),
        },
      ],
    });
    expect(result.success, JSON.stringify(result)).toBe(false);
    await saved(host, expected);
  } finally {
    host.stop();
  }
});

it.each(["人工先拆分", "Agent 先改色"])("%s时合并跨度与行颜色交错不丢单元格", async order => {
  const value = initial();
  const table = value[1] as TableElement;
  table.children[0].children[0].colSpan = 2;
  table.children[0].children[0].children = [{ type: "formatted", text: "A1\nB1" }];
  table.children[0].children[1].children = [{ type: "formatted", text: "" }];
  const host = await openContentToolHost(value, ipc);
  try {
    const expected = await host.current();
    const request = await colorRequest(await read(host), 1, "orange");
    const human = await host.prepareHumanEdit(editor => {
      expect(splitCells(editor, [1], { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 1 })).toBe(
        true
      );
    });
    delete cell(expected, 0, 0).colSpan;
    if (order === "人工先拆分") {
      await human.commit();
      expired(await apply(host, request));
    } else {
      applied(await apply(host, request));
      row(expected, 1).color = "orange";
      await human.commit();
    }
    await saved(host, expected);
  } finally {
    host.stop();
  }
});

it("两个 Agent 同时替换同一格，落库恰好采用一个完整结果且另一条过期", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const snapshots = await Promise.all([read(host, "甲"), read(host, "乙")]);
    const requests = await Promise.all([
      textRequest(host, snapshots[0], "A1", "甲结果", "甲"),
      textRequest(host, snapshots[1], "A1", "乙结果", "乙"),
    ]);
    const results = await Promise.all([
      apply(host, requests[0], "甲"),
      apply(host, requests[1], "乙"),
    ]);
    const accepted = results
      .map((result, index) => ({ result, index }))
      .filter(item => item.result.items?.[0]?.status === "accepted");
    expect(accepted, JSON.stringify(results)).toHaveLength(1);
    const winner = accepted[0].index;
    expired(results[1 - winner]);
    const expected = structuredClone(original);
    leaf(expected, 0, 0).text = winner === 0 ? "甲结果" : "乙结果";
    await saved(host, expected);
    await undo(host, results[winner]);
    await saved(host, original);
  } finally {
    host.stop();
  }
});
it("两个 Agent 修改同一格内不相交文字，锚点跟随并保留两边修改", async () => {
  const value = initial();
  (value[1] as TableElement).children[0].children[0].children = [
    { type: "formatted", text: "甲间隔乙" },
  ];
  const host = await openContentToolHost(value, ipc);
  try {
    const expected = await host.current();
    const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
    const requests = await Promise.all([
      textRequest(host, a, "甲", "丙", "甲"),
      textRequest(host, b, "乙", "丁", "乙"),
    ]);
    const results = await Promise.all([
      apply(host, requests[0], "甲"),
      apply(host, requests[1], "乙"),
    ]);
    results.forEach(applied);
    leaf(expected, 0, 0).text = "丙间隔丁";
    await saved(host, expected);
  } finally {
    host.stop();
  }
});
it.each(["合并单元格", "移动行", "删除整表"])(
  "一个 Agent %s、另一个改色，旧快照竞争不产生混合结构",
  async operation => {
    const host = await openContentToolHost(initial(), ipc);
    try {
      const original = await host.current();
      const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
      const structural = structuredClone(original);
      if (operation === "合并单元格") {
        cell(structural, 0, 0).colSpan = 2;
        leaf(structural, 0, 0).text = "A1\nB1";
        leaf(structural, 0, 1).text = "";
      } else if (operation === "移动行") children(structural[1]).reverse();
      const request = {
        snapshotId: a.snapshotId,
        operations: [
          {
            op: operation === "删除整表" ? "delete" : "replace",
            locator: { kind: "block-id", blockId: original[1].collabId },
            ...(operation === "删除整表"
              ? {}
              : {
                  text: encodeTauMarkdown([structural[1]], {
                    processor: desktopMarkdown,
                    fragment: true,
                  }),
                }),
          },
        ],
      };
      const color = await colorRequest(b, 2, "orange");
      const results = await Promise.all([apply(host, request, "甲"), apply(host, color, "乙")]);
      const accepted = results
        .map((result, index) => ({ result, index }))
        .filter(item => item.result.items?.[0]?.status === "accepted");
      expect(accepted, JSON.stringify(results)).toHaveLength(1);
      const winner = accepted[0].index;
      expired(results[1 - winner]);
      const expected =
        winner === 0
          ? operation === "删除整表"
            ? [original[0], original[2]]
            : structural
          : structuredClone(original);
      if (winner === 1) row(expected, 2).color = "orange";
      await saved(host, expected);
      await undo(host, results[winner]);
      await saved(host, original);
    } finally {
      host.stop();
    }
  }
);
it("人工离线与 Agent 同时给同一行改色，结果收敛到一个合法颜色且其余数据完整", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const human = await host.prepareHumanEdit(editor => {
      expect(setRowColor(editor, [1], 1, 1, "red")).toBe(true);
    });
    applied(await apply(host, await colorRequest(await read(host), 1, "orange")));
    await human.commit();
    const humanWins = structuredClone(original),
      agentWins = structuredClone(original);
    row(humanWins, 1).color = "red";
    row(agentWins, 1).color = "orange";
    const current = await host.current();
    expect([humanWins, agentWins]).toContainEqual(current);
    await saved(host, current);
  } finally {
    host.stop();
  }
});
it("人在表内保持编辑光标时 Agent 留待处理，人工离开后可接受并落盘", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const expected = await host.current();
    const snapshot = await read(host);
    const state = must(host.fixture.localSessions.get(host.fixture.localId), "本机会话");
    const tree = new NodeTree(state.doc);
    try {
      state.awareness.setLocalState({
        activity: "editing",
        user: { agent: false },
        nodeTreeSelection: {
          range: {
            focus: Buffer.from(
              Y.encodeRelativePosition(
                tree.capturePosition(String(cell(expected, 0, 0).collabId), 0)
              )
            ).toString("base64"),
          },
        },
      });
      const result = await apply(host, await colorRequest(snapshot, 1, "orange"));
      expect(result.items, JSON.stringify(result)).toMatchObject([{ status: "pending" }]);
      expect(await host.current()).toEqual(expected);
      const [item] = host.agent.suggestions.list(host.fixture.db, {
        proposalId: result.proposalId,
      });
      state.awareness.setLocalState(null);
      expect(await host.agent.suggestions.accept(host.fixture.db, 7, [item.id])).toMatchObject([
        { status: "accepted" },
      ]);
      row(expected, 1).color = "orange";
      await saved(host, expected);
    } finally {
      tree.dispose();
    }
  } finally {
    host.stop();
  }
});
it("读取后撤回 Agent 修改权限，旧快照不能越权改色", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const request = await colorRequest(await read(host), 1, "orange");
    host.agent.permissions.set(host.fixture.db, 7, "甲", "readonly");
    const result = await apply(host, request);
    expect(result).toMatchObject({ success: false, errorCode: "READ_ONLY" });
    await saved(host, original);
  } finally {
    host.stop();
  }
});
it("整表删除后迟到的人工输入不复活整表，撤销删除可以保全迟到输入", async () => {
  const host = await openContentToolHost(initial(), ipc);
  try {
    const original = await host.current();
    const human = await host.prepareHumanEdit(editor =>
      Transforms.insertText(editor, "迟到", { at: { path: [1, 0, 0, 0], offset: 2 } })
    );
    const snapshot = await read(host);
    const result = await apply(host, {
      snapshotId: snapshot.snapshotId,
      operations: [{ op: "delete", locator: { kind: "block-id", blockId: original[1].collabId } }],
    });
    applied(result);
    await human.commit();
    await saved(host, [original[0], original[2]]);
    await undo(host, result);
    leaf(original, 0, 0).text = "A1迟到";
    await saved(host, original);
  } finally {
    host.stop();
  }
});

async function sharedSaved(host: Host, expected: Nodes) {
  const shared = must([...host.fixture.runtime.content.sessions.values()][0], "共享会话");
  await vi.waitFor(() => expect(readNodeDocument(shared.doc).content).toEqual(expected), {
    timeout: 8000,
  });
  await vi.waitFor(() => expect(shared.provider?.synced).toBe(true), { timeout: 8000 });
  await saved(host, expected);
  const opened = must(host.fixture.runtime.content.sessions.get(shared.info.id), "重开的共享会话");
  await vi.waitFor(
    () => {
      expect(opened.provider?.synced).toBe(true);
      expect(opened.provider?.hasUnsyncedChanges).toBe(false);
    },
    { timeout: 8000 }
  );
  const remote = host.fixture.server.store.loadDocument(shared.info.id);
  try {
    expect(readNodeDocument(remote).content).toEqual(expected);
  } finally {
    remote.destroy();
  }
}
it("共享表格经真实 WebSocket 接收人工输入后，两名 Agent 的旧改色均被拒绝并可重读续改", async () => {
  const host = await openContentToolHost(initial(), ipc, {}, true);
  try {
    await host.fixture.runtime.createContent(host.fixture.event, 7);
    const expected = await host.current();
    const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
    const requests = await Promise.all([colorRequest(a, 0, "red"), colorRequest(b, 2, "orange")]);
    const human = await host.prepareHumanEdit(editor =>
      Transforms.insertText(editor, "人", { at: { path: [1, 1, 0, 0], offset: 2 } })
    );
    await human.commit();
    leaf(expected, 1, 0).text = "A2人";
    const results = await Promise.all([
      apply(host, requests[0], "甲"),
      apply(host, requests[1], "乙"),
    ]);
    results.forEach(expired);
    await sharedSaved(host, expected);
    applied(await apply(host, await colorRequest(await read(host, "甲"), 0, "red"), "甲"));
    row(expected, 0).color = "red";
    await sharedSaved(host, expected);
    applied(await apply(host, await colorRequest(await read(host, "乙"), 2, "orange"), "乙"));
    row(expected, 2).color = "orange";
    await sharedSaved(host, expected);
  } finally {
    host.stop();
  }
}, 45000);
it("共享表格上人工合并与两名 Agent 不相交文字并发，三个结果均耐久保留", async () => {
  const host = await openContentToolHost(initial(), ipc, {}, true);
  try {
    await host.fixture.runtime.createContent(host.fixture.event, 7);
    const expected = await host.current();
    const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
    const requests = await Promise.all([
      textRequest(host, a, "A2", "甲二", "甲"),
      textRequest(host, b, "B3", "乙三", "乙"),
    ]);
    const human = await host.prepareHumanEdit(editor => {
      expect(mergeCells(editor, [1], { rowStart: 0, rowEnd: 0, colStart: 0, colEnd: 1 })).toBe(
        true
      );
    });
    const [one, two] = await Promise.all([
      apply(host, requests[0], "甲"),
      apply(host, requests[1], "乙"),
      human.commit(),
    ]);
    [one, two].forEach(applied);
    leaf(expected, 0, 0).text = "A1\nB1";
    cell(expected, 0, 0).colSpan = 2;
    leaf(expected, 0, 1).text = "";
    leaf(expected, 1, 0).text = "甲二";
    leaf(expected, 2, 1).text = "乙三";
    await sharedSaved(host, expected);
    await undo(host, one);
    leaf(expected, 1, 0).text = "A2";
    await sharedSaved(host, expected);
    await undo(host, two);
    leaf(expected, 2, 1).text = "B3";
    await sharedSaved(host, expected);
  } finally {
    host.stop();
  }
}, 45000);
it("共享整表删除后的离线输入经服务器重启和断线重连仍能随撤销恢复", async () => {
  const host = await openContentToolHost(initial(), ipc, {}, true);
  try {
    const { documentId } = await host.fixture.runtime.createContent(host.fixture.event, 7);
    const expected = await host.current();
    const human = await host.prepareHumanEdit(editor =>
      Transforms.insertText(editor, "离线", { at: { path: [1, 0, 0, 0], offset: 2 } })
    );
    const snapshot = await read(host);
    const result = await apply(host, {
      snapshotId: snapshot.snapshotId,
      operations: [{ op: "delete", locator: { kind: "block-id", blockId: expected[1].collabId } }],
    });
    applied(result);
    await sharedSaved(host, [expected[0], expected[2]]);
    const afterDeletion = host.fixture.server.store.operations.sequence(documentId);
    const address = must([...host.fixture.runtime.content.sessions.values()][0], "共享会话").info
      .serverUrl;
    for (const transport of host.fixture.runtime.transports.values()) transport.disconnect();
    await human.commit();
    const beforeRestart = host.fixture.server.store.operations.sequence(documentId);
    // 传输断开期间，人工增量只保存在客户端；重连后才进入服务端操作账本。
    expect(beforeRestart).toBe(afterDeletion);
    const dataDir = host.fixture.server.config.dataDir;
    await host.fixture.server.app.close();
    const restarted = await createServer({ dataDir, logger: false });
    await restarted.app.listen({ host: "127.0.0.1", port: Number(new URL(address).port) });
    Object.assign(host.fixture.server, restarted);
    expect(host.fixture.server.store.operations.sequence(documentId)).toBe(beforeRestart);
    for (const transport of host.fixture.runtime.transports.values()) await transport.connect();
    await undo(host, result);
    leaf(expected, 0, 0).text = "A1离线";
    await sharedSaved(host, expected);
    // 重连先提交离线人工增量，随后撤销再写入一条独立的服务端操作。
    expect(host.fixture.server.store.operations.sequence(documentId)).toBe(beforeRestart + 2);
  } finally {
    host.stop();
  }
}, 45000);

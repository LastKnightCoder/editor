import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createMobileData } from "./data";
import { PluginHost, createMemoryStorage } from "@tau/plugins/host";
import { PluginPermissionBroker } from "@tau/plugins/permission-host";
import { definePlugin, type PluginContext } from "@tau/plugins";
import { registerContentWriter } from "../../services/contentWriteCoordinator";
import { createNodeDocument } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { ContentSaveSnapshot } from "../../services/content-document-state";
import {
  activeDatabase,
  setActiveDatabase,
  databaseReplacementState,
} from "../../services/database-runtime";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../services/pluginContentSession", () => ({
  readPluginSharedContent: vi.fn(),
  writePluginSharedContent: vi.fn(),
}));
const nodes = [{ type: "paragraph", children: [{ type: "formatted", text: "原文" }] }];
const original = {
  owners: ["card"],
  own: false,
  binding: null,
  document: {
    contentId: 1,
    createTime: 1,
    updateTime: 1,
    count: 2,
    content: nodes,
    contracts: {},
    revision: "revision-1",
    documentId: "document",
    librarySourceId: "library",
  },
};
const context = () =>
  ({ pluginId: "test.data", signal: new AbortController().signal }) as PluginContext;
beforeEach(() => vi.clearAllMocks());

it("宿主候选丢确认后接纳同包已提交的回执，资料库切换后不确认迟到结果", async () => {
  const previous = activeDatabase();
  setActiveDatabase("one.db");
  const contract = await prepareContentContract("fixture.paragraph", {
    type: "paragraph",
    kind: "block",
    dataVersion: 1,
  });
  const contracts = { [contract.id]: contract.contract };
  const content = [
    {
      type: "paragraph" as const,
      collabId: "node",
      tauContract: contract.id,
      children: [{ type: "formatted" as const, text: "原文" }],
    },
  ];
  const doc = await createNodeDocument(
    { documentId: "document", baselineId: "baseline", epoch: 0 },
    { title: "", content, bannerBg: "", bannerPosition: "center" },
    contracts
  );
  const data = createMobileData("one.db", "session", vi.fn());
  try {
    let granted = true;
    const plugin = {
      ...context(),
      permissions: {
        ...context().permissions,
        query: async () => (granted ? ("granted" as const) : ("denied" as const)),
      },
    };
    const head = { ...original.document, content, contracts, card: null };
    const candidate = ContentSaveSnapshot.capture(doc, head, {
      database: "one.db",
      generation: "generation",
      version: databaseReplacementState("one.db").version,
    });
    const prepared = await candidate.prepare();
    const committed = {
      ...original,
      document: { ...head, revision: "committed-revision", stateHash: prepared.documentState.hash },
    };
    vi.mocked(invoke).mockResolvedValue(committed);
    const result = await data.saveComponentContent(
      plugin,
      "1:1",
      content,
      contracts,
      head.revision,
      candidate
    );
    expect(result.stateHash).toBe(prepared.documentState.hash);
    expect(vi.mocked(invoke).mock.calls.every(([name]) => name === "plugin_data_read")).toBe(true);
    vi.mocked(invoke).mockImplementation(async () => {
      setActiveDatabase("two.db");
      return committed;
    });
    await expect(
      data.saveComponentContent(plugin, "1:1", content, contracts, head.revision, candidate)
    ).rejects.toThrow("DATABASE_REPLACED");
    setActiveDatabase("one.db");
    granted = false;
    vi.mocked(invoke).mockResolvedValue(committed);
    await expect(
      data.saveComponentContent(plugin, "1:1", content, contracts, head.revision, candidate)
    ).rejects.toThrow("授权已失效");
  } finally {
    data.dispose();
    doc.destroy();
    setActiveDatabase(previous);
    vi.mocked(invoke).mockReset();
  }
});

it("真实 PluginHost 在授权前不执行查询，允许后使用固定库和 token", async () => {
  vi.mocked(invoke).mockResolvedValue({ items: [] });
  const broker = new PluginPermissionBroker({ read: async () => ({}), write: vi.fn() }, () => true);
  const data = createMobileData("one.db", "session-one", vi.fn());
  const host = new PluginHost({
    workspaceId: "one.db",
    storage: createMemoryStorage(),
    data,
    permissions: broker,
  });
  let plugin!: PluginContext;
  host.registerTrusted({
    ...definePlugin({
      id: "test.data",
      name: "测试",
      version: "1",
      create: () => ({
        activate(value) {
          plugin = value;
        },
      }),
    }),
    permissions: ["cards:read"],
  });
  await host.enable("test.data");
  const pending = plugin.data.cards.query({ limit: 2 });
  await vi.waitFor(() => expect(broker.prompts).toHaveLength(1));
  expect(invoke).not.toHaveBeenCalled();
  await broker.prompts[0].decide("once");
  expect(await pending).toEqual({ items: [] });
  expect(invoke).toHaveBeenCalledWith(
    "plugin_data_read",
    expect.objectContaining({
      database: "one.db",
      token: "session-one",
      pluginId: "test.data",
      request: expect.objectContaining({ entity: "card" }),
    })
  );
  await host.dispose();
  broker.dispose();
  data.dispose();
});
it("冲洗活动编辑器后重新比较版本，旧请求不覆盖新保存的输入", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      ...original,
      document: { ...original.document, revision: "revision-2" },
    });
  const flush = vi.fn(async () => true);
  const stop = registerContentWriter("library", "document", { flush, clean: () => true });
  const data = createMobileData("one.db", "session", vi.fn());
  try {
    await expect(
      data.editContent(
        context(),
        "1:1",
        { op: "append", content: { markdown: "追加" } },
        "revision-1"
      )
    ).rejects.toMatchObject({ name: "PluginConflictError" });
    expect(flush).toHaveBeenCalledOnce();
    expect(vi.mocked(invoke).mock.calls.every(([name]) => name === "plugin_data_read")).toBe(true);
  } finally {
    stop();
    data.dispose();
  }
});
it("原生版本冲突映射为插件冲突错误，不伪造成功刷新", async () => {
  vi.mocked(invoke).mockRejectedValue("PLUGIN_CONFLICT: 已变化");
  const changed = vi.fn();
  const data = createMobileData("one.db", "session", changed);
  await expect(data.update(context(), "card", "1", { pinned: true }, "1")).rejects.toMatchObject({
    name: "PluginConflictError",
  });
  expect(changed).not.toHaveBeenCalled();
  data.dispose();
});
it("会话取消后的迟到读取不交给插件，释放后不能执行恢复", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const controller = new AbortController();
  const current = { ...context(), signal: controller.signal };
  const data = createMobileData("one.db", "session", vi.fn());
  const pending = data.get(current, "card", "1");
  controller.abort();
  finish({ id: "1" });
  await expect(pending).rejects.toThrow();
  data.dispose();
  await expect(data.restore("test.data", 1)).rejects.toThrow("会话已结束");
  expect(invoke).toHaveBeenCalledTimes(1);
});
it("不支持的业务接口不会落到普通当前库命令", async () => {
  const data = createMobileData("one.db", "session", vi.fn());
  await expect(data.notebookResources(context(), "1")).rejects.toThrow("尚未提供");
  expect(invoke).not.toHaveBeenCalled();
  data.dispose();
});

it("replaceText 拒绝重叠的多处命中，不发出正文写入", async () => {
  vi.mocked(invoke).mockResolvedValue({
    ...original,
    document: {
      ...original.document,
      content: [{ type: "paragraph", children: [{ type: "formatted", text: "aaa" }] }],
    },
  });
  const data = createMobileData("one.db", "session", vi.fn());
  try {
    await expect(
      data.editContent(
        context(),
        "1:1",
        { op: "replaceText", find: "aa", markdown: "替换" },
        "revision-1"
      )
    ).rejects.toThrow("恰好出现一次");
    expect(vi.mocked(invoke).mock.calls.every(([name]) => name === "plugin_data_read")).toBe(true);
  } finally {
    data.dispose();
  }
});

it("shareOf 仅在新建原生内容时传递引用，先认领并复验目标写权限", async () => {
  vi.mocked(invoke).mockResolvedValue({ id: "2" });
  const ready = vi.fn(async () => undefined);
  const permission = vi.fn(async (_context: PluginContext, _permission: string) => undefined);
  const data = createMobileData("one.db", "session", vi.fn(), permission, ready);
  try {
    await data.create(context(), "card", { content: { shareOf: "8:9" } });
    await data.create(context(), "article", { title: "文章", content: { shareOf: "8:9" } });
    await data.createDocument(context(), {
      projectId: "1",
      title: "文档",
      content: { shareOf: "8:9" },
    });
    expect(ready).toHaveBeenCalledTimes(3);
    expect(permission.mock.calls.map(([, kind]) => kind)).toEqual([
      "cards:write",
      "articles:write",
      "documents:write",
    ]);
    for (const [, args] of vi.mocked(invoke).mock.calls)
      expect(args).toMatchObject({
        database: "one.db",
        token: "session",
        request: { content: { shareOf: "8:9" } },
      });
    await expect(data.prepareContent(context(), { shareOf: "8:9" })).rejects.toThrow("只用于新建");
  } finally {
    data.dispose();
  }
});

it("copyOf 沿用复制契约，正文准备不申请来源读取权限", async () => {
  vi.mocked(invoke).mockResolvedValue(original);
  const permission = vi.fn(async () => {
    throw new Error("未获读取授权");
  });
  const data = createMobileData("one.db", "session", vi.fn(), permission);
  try {
    expect((await data.prepareContent(context(), { copyOf: "1:1" })).nodes.length).toBeGreaterThan(
      0
    );
    expect(permission).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.every(([command]) => command === "plugin_data_read")).toBe(
      true
    );
  } finally {
    data.dispose();
  }
});

it("shareOf 认领等待期间停用不会继续创建原生内容", async () => {
  let finish!: () => void;
  const data = createMobileData(
    "one.db",
    "session",
    vi.fn(),
    undefined,
    () =>
      new Promise<void>(resolve => {
        finish = resolve;
      })
  );
  const controller = new AbortController();
  const pending = data.create({ ...context(), signal: controller.signal }, "card", {
    content: { shareOf: "8:9" },
  });
  controller.abort();
  finish();
  await expect(pending).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
  data.dispose();
});

it("插件新建和冷写先通过原库token保全契约资源，正文候选和普通属性保持原输入", async () => {
  const image = await prepareContentContract("fixture.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    contracts = { [image.id]: image.contract },
    nodes = [
      {
        type: "image",
        tauContract: image.id,
        url: "~/.editor/resources/source.png",
        ordinary: "~/.editor/private.db",
        children: [{ type: "formatted", text: "" }],
      },
    ],
    reference = `tau-resource:${"a".repeat(64)}`;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "plugin_library_resource") return reference;
    if (command === "plugin_data_read")
      return { ...original, document: { ...original.document, contracts, content: nodes } };
    if (command === "plugin_data_write")
      return { id: "created", document: { ...original.document, revision: "saved" } };
    throw new Error(`unexpected plugin input ${command}`);
  });
  const data = createMobileData("one.db", "token", () => undefined);
  try {
    await data.create(context(), "card", { content: { nodes: nodes as never, contracts } });
    const commands = vi.mocked(invoke).mock.calls;
    expect(commands[0]).toEqual([
      "plugin_library_resource",
      { database: "one.db", token: "token", pluginId: "test.data", reference: nodes[0].url },
    ]);
    expect(commands.at(-1)).toEqual([
      "plugin_data_write",
      expect.objectContaining({
        database: "one.db",
        token: "token",
        request: expect.objectContaining({
          content: expect.objectContaining({
            nodes: [expect.objectContaining({ url: reference, ordinary: nodes[0].ordinary })],
          }),
        }),
      }),
    ]);
    expect(nodes[0].url).toBe("~/.editor/resources/source.png");
    vi.mocked(invoke).mockClear();
    await data.editContent(
      context(),
      "1:1",
      { op: "replaceAll", content: { nodes: nodes as never, contracts } },
      "revision-1"
    );
    expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "plugin_library_resource")).toBe(
      true
    );
    expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual([
      "plugin_data_write",
      expect.objectContaining({
        request: expect.objectContaining({
          ref: "1:1",
          expectedRevision: "revision-1",
          nodes: [expect.objectContaining({ url: reference })],
        }),
      }),
    ]);
  } finally {
    data.dispose();
  }
});

it("插件资源准备失败或停用时不交付正文写入", async () => {
  const image = await prepareContentContract("fixture.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    contracts = { [image.id]: image.contract },
    nodes = [
      {
        type: "image",
        tauContract: image.id,
        url: "~/.editor/resources/source.png",
        children: [{ type: "formatted", text: "" }],
      },
    ];
  let release: ((value: string) => void) | undefined;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "plugin_library_resource")
      return new Promise<string>(resolve => {
        release = resolve;
      });
    return { ...original, document: { ...original.document, contracts, content: nodes } };
  });
  const data = createMobileData("one.db", "token", () => undefined);
  const pending = data.create(context(), "card", { content: { nodes: nodes as never, contracts } });
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  data.dispose();
  release?.(`tau-resource:${"a".repeat(64)}`);
  await expect(pending).rejects.toThrow("会话已结束");
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "plugin_data_write")).toBe(false);
  vi.mocked(invoke).mockClear();
  const failing = createMobileData("one.db", "token", () => undefined);
  try {
    vi.mocked(invoke).mockRejectedValue(new Error("resource rollback"));
    await expect(
      failing.prepareContent(context(), { nodes: nodes as never, contracts })
    ).rejects.toThrow("resource rollback");
  } finally {
    failing.dispose();
  }
});

it("插件编辑共享正文时不生成个人库资源引用", async () => {
  const { readPluginSharedContent, writePluginSharedContent } =
    await import("../../services/pluginContentSession");
  const image = await prepareContentContract("fixture.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    contracts = { [image.id]: image.contract },
    nodes = [
      {
        type: "image",
        tauContract: image.id,
        url: "~/.editor/resources/source.png",
        children: [{ type: "formatted", text: "" }],
      },
    ];
  vi.mocked(readPluginSharedContent).mockResolvedValue({
    nodes: nodes as never,
    contracts,
    revision: "shared-revision",
  });
  vi.mocked(writePluginSharedContent).mockResolvedValue("shared-saved");
  vi.mocked(invoke).mockResolvedValue({
    ...original,
    own: true,
    binding: "room",
    document: { ...original.document, contracts, content: nodes },
  });
  const data = createMobileData("one.db", "token", () => undefined);
  try {
    expect(
      await data.editContent(
        context(),
        "1:1",
        { op: "replaceAll", content: { nodes: nodes as never, contracts } },
        "shared-revision"
      )
    ).toEqual({ revision: "shared-saved" });
    expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "plugin_library_resource")).toBe(
      false
    );
    expect(vi.mocked(writePluginSharedContent).mock.calls.at(-1)?.[1]).toEqual([
      expect.objectContaining({ url: nodes[0].url }),
    ]);
  } finally {
    data.dispose();
  }
});

it("替换正文保留已观察同契约节点身份，重复或变型身份不会复用", async () => {
  const paragraph = await prepareContentContract("fixture.paragraph", {
      type: "paragraph",
      dataVersion: 1,
      kind: "block",
    }),
    image = await prepareContentContract("fixture.image", {
      type: "image",
      dataVersion: 1,
      kind: "block",
      isVoid: true,
      resources: [],
    }),
    contracts = { [paragraph.id]: paragraph.contract, [image.id]: image.contract },
    originalNodes = [
      {
        type: "paragraph",
        collabId: "same",
        tauContract: paragraph.id,
        children: [{ type: "formatted", text: "before" }],
      },
      {
        type: "paragraph",
        collabId: "changed-type",
        tauContract: paragraph.id,
        children: [{ type: "formatted", text: "other" }],
      },
    ],
    next = [
      { ...originalNodes[0], children: [{ type: "formatted", text: "after" }] },
      { ...originalNodes[0] },
      {
        type: "image",
        collabId: "changed-type",
        tauContract: image.id,
        children: [{ type: "formatted", text: "" }],
      },
    ];
  vi.mocked(invoke).mockImplementation(async command =>
    command === "plugin_data_read"
      ? { ...original, document: { ...original.document, contracts, content: originalNodes } }
      : { document: { ...original.document, revision: "saved" } }
  );
  const data = createMobileData("one.db", "token", () => undefined);
  try {
    await data.editContent(
      context(),
      "1:1",
      { op: "replaceAll", content: { nodes: next as never, contracts } },
      "revision-1"
    );
    const request = vi
      .mocked(invoke)
      .mock.calls.find(([name]) => name === "plugin_data_write")?.[1] as
      | { request: { nodes: { collabId: string }[] } }
      | undefined;
    if (!request) throw new Error("native content request absent");
    expect(request.request.nodes[0]?.collabId).toBe("same");
    expect(request.request.nodes[1]?.collabId).not.toBe("same");
    expect(request.request.nodes[2]?.collabId).not.toBe("changed-type");
    expect(new Set(request.request.nodes.map(node => node.collabId)).size).toBe(
      request.request.nodes.length
    );
    expect(next[1]?.collabId).toBe("same");
  } finally {
    data.dispose();
  }
});

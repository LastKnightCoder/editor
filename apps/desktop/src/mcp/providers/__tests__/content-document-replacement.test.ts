import { resetAfterEach } from "../../../../src-electron/main/modules/collaboration/__tests__/manager-node-document.mocks";
import { openContentToolHost } from "./content-edit-tool-host";
import { afterEach, expect, it, vi } from "vitest";
import { decodeTauMarkdown, encodeTauMarkdown } from "@tau/markdown";
import { prepareContentContract, validateContentContracts } from "@tau/db-schema/content-contracts";
import { desktopMarkdown } from "@/utils/markdown";
import { hashMarkdown } from "@/services/content-editing/snapshot";
import { useContentEditReviewStore } from "@/services/content-editing/proposal-store";

const { ipc } = vi.hoisted(() => {
  const ipc = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { platform: "darwin", invoke: ipc, on: vi.fn(), off: vi.fn(), send: vi.fn() },
  });
  return { ipc };
});

afterEach(async () => {
  useContentEditReviewStore.setState({ proposals: {}, checkpoints: {} });
  await resetAfterEach();
});

async function openDocument() {
  const lib = await openContentToolHost(
    [
      { type: "paragraph", children: [{ type: "formatted", text: "原正文" }] },
      { type: "header", level: 1, children: [{ type: "formatted", text: "旧标题" }] },
    ],
    ipc
  );
  const read = await lib.run("get_content_markdown", { contentId: 7 });
  const decoded = decodeTauMarkdown(read.markdown, { processor: desktopMarkdown });
  const contracts = await validateContentContracts(decoded.metadata.contracts);
  const original = await lib.current();
  const content = [{ ...original[0], children: [{ type: "formatted", text: "更新后的正文" }] }];
  const replace = (text: string, dryRun = false, op = "replace") =>
    lib.run("apply_content_edit_operations", {
      target: { contentId: 7 },
      snapshotId: read.snapshotId,
      dryRun,
      operations: [{ op, locator: { kind: "full-document" }, text }],
    });
  return { lib, read, metadata: decoded.metadata, contracts, original, content, replace };
}

// 约三万字符的全文请求曾返回取消；验证真实编辑和重开，避免把字符数当成容量上限。
it("约三万字符的全文替换可以保存并在重开后完整读回", async () => {
  const { lib, content, replace } = await openDocument();
  try {
    const text = "正文🙂\n".repeat(6_000);
    const nodes = [{ ...content[0], children: [{ type: "formatted", text }] }];
    const source = encodeTauMarkdown(nodes, { processor: desktopMarkdown });
    expect(await replace(source)).toMatchObject({ action: "applied" });
    await lib.reopen();
    expect(await lib.current()).toMatchObject([
      { type: "paragraph", children: [{ type: "formatted", text }] },
    ]);
    expect(lib.diskContent()).toEqual(await lib.current());
  } finally {
    lib.stop();
  }
});

// 全文重写曾要求回传已不再使用的全部契约，省略元信息或只传使用项都会被拒绝。
it.each(["省略 tau-meta", "空契约字典", "仅使用的契约", "完整契约重排"])(
  "%s 时全文重写自动保留原有契约，预览、保存和重开一致",
  async mode => {
    const { lib, read, metadata, contracts, original, content, replace } = await openDocument();
    try {
      const id = String(original[0].tauContract);
      const supplied =
        mode === "省略 tau-meta"
          ? undefined
          : mode === "空契约字典"
            ? { contracts: {} }
            : mode === "仅使用的契约"
              ? { contracts: { [id]: contracts[id] } }
              : { contracts: Object.fromEntries(Object.entries(contracts).reverse()) };
      const source = encodeTauMarkdown(content, { processor: desktopMarkdown, metadata: supplied });
      const preview = await replace(source, true);
      expect(preview, JSON.stringify(preview)).toMatchObject({ success: true });
      expect(decodeTauMarkdown(preview.markdown).metadata).toEqual(metadata);
      expect(preview.afterHash).toBe(hashMarkdown(preview.markdown));
      expect(preview.patches[0]).toMatchObject({
        afterText: preview.markdown,
        charDelta: preview.markdown.length - read.markdown.length,
      });
      expect(await lib.current()).toEqual(original);
      const result = await replace(source);
      expect(result, JSON.stringify(result)).toMatchObject({ action: "applied" });
      await lib.reopen();
      expect(await lib.current()).toMatchObject([
        { type: "paragraph", children: [{ text: "更新后的正文" }] },
      ]);
      const saved = await lib.run("get_content_markdown", { contentId: 7 });
      expect(decodeTauMarkdown(saved.markdown).metadata).toEqual(metadata);
      expect(lib.diskContent()).toEqual(await lib.current());
    } finally {
      lib.stop();
    }
  }
);

it("只声明新增节点契约时沿用旧字典，并在重开后保留新增节点的数据", async () => {
  const { lib, metadata, contracts, replace } = await openDocument();
  try {
    const added = await prepareContentContract("test.replacement", {
      type: "replacement.unknown",
      dataVersion: 1,
      kind: "block",
    });
    const node = {
      type: "replacement.unknown",
      tauContract: added.id,
      payload: { retained: "未知节点的数据" },
      children: [{ type: "formatted", text: "新节点" }],
    };
    const source = encodeTauMarkdown([node], {
      metadata: { contracts: { [added.id]: added.contract } },
    });
    const expectedMetadata = {
      ...metadata,
      contracts: { ...contracts, [added.id]: added.contract },
    };
    const preview = await replace(source, true);
    expect(preview, JSON.stringify(preview)).toMatchObject({ success: true });
    expect(decodeTauMarkdown(preview.markdown).metadata).toEqual(expectedMetadata);
    expect(preview.afterHash).toBe(hashMarkdown(preview.markdown));
    const result = await replace(source);
    expect(result, JSON.stringify(result)).toMatchObject({ action: "applied" });
    await lib.reopen();
    expect(await lib.current()).toMatchObject([node]);
    const saved = await lib.run("get_content_markdown", { contentId: 7 });
    expect(decodeTauMarkdown(saved.markdown).metadata).toEqual(expectedMetadata);
  } finally {
    lib.stop();
  }
});

it.each(["replace", "delete"])("以 %s 清空全文时保留契约，预览 hash 与写回内容一致", async op => {
  const { lib, read, metadata, replace } = await openDocument();
  try {
    const preview = await replace("", true, op);
    expect(preview, JSON.stringify(preview)).toMatchObject({ success: true });
    const decoded = decodeTauMarkdown(preview.markdown);
    expect(decoded.content).toEqual([]);
    expect(decoded.metadata).toEqual(metadata);
    expect(preview.afterHash).toBe(hashMarkdown(preview.markdown));
    expect(preview.patches[0]).toMatchObject({
      afterText: preview.markdown,
      charDelta: preview.markdown.length - read.markdown.length,
    });
    const result = await replace("", false, op);
    expect(result, JSON.stringify(result)).toMatchObject({ action: "applied" });
    await lib.reopen();
    expect(await lib.current()).toEqual([]);
    const saved = await lib.run("get_content_markdown", { contentId: 7 });
    expect(decodeTauMarkdown(saved.markdown).metadata).toEqual(metadata);
  } finally {
    lib.stop();
  }
});

it.each(["paragraph", "header"])(
  "修改已有 %s 契约时整篇拒绝，即使替换后已不使用该契约",
  async type => {
    const { lib, contracts, original, content, replace } = await openDocument();
    try {
      const entry = Object.entries(contracts).find(([, contract]) => contract.type === type);
      if (!entry) throw new Error("缺少原有契约");
      const [id, contract] = entry;
      const source = encodeTauMarkdown(content, {
        processor: desktopMarkdown,
        metadata: { contracts: { [id]: { ...contract, dataVersion: contract.dataVersion + 1 } } },
      });
      expect(await replace(source, true)).toMatchObject({
        success: false,
        errorCode: "IMMUTABLE_METADATA",
      });
      expect(await replace(source)).toMatchObject({
        success: false,
        errorCode: "IMMUTABLE_METADATA",
      });
      expect(await lib.current()).toEqual(original);
    } finally {
      lib.stop();
    }
  }
);

it("不能通过新摘要重新声明已有节点的数据版本", async () => {
  const { lib, contracts, original, content, replace } = await openDocument();
  try {
    const contract = Object.values(contracts).find(contract => contract.type === "paragraph");
    if (!contract || contract.domain !== "editor-node") throw new Error("缺少段落契约");
    const conflicting = await prepareContentContract(contract.owner, {
      type: contract.type,
      dataVersion: contract.dataVersion,
      kind: "inline",
    });
    const source = encodeTauMarkdown(content, {
      processor: desktopMarkdown,
      metadata: { contracts: { [conflicting.id]: conflicting.contract } },
    });
    expect(await replace(source)).toMatchObject({
      success: false,
      errorCode: "INVALID_NATIVE_MARKDOWN",
    });
    expect(await lib.current()).toEqual(original);
  } finally {
    lib.stop();
  }
});

it.each([{ contracts: [] }, { contracts: "无效字典" }, { contracts: null }])(
  "契约字典不是对象时拒绝全文替换并保留原文（$contracts）",
  async ({ contracts }) => {
    const { lib, original, content, replace } = await openDocument();
    try {
      const source = encodeTauMarkdown(content, { metadata: { contracts } });
      expect(await replace(source)).toMatchObject({
        success: false,
        errorCode: "INVALID_NATIVE_MARKDOWN",
      });
      expect(await lib.current()).toEqual(original);
    } finally {
      lib.stop();
    }
  }
);

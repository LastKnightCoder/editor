import { resetAfterEach } from "../../../../src-electron/main/modules/collaboration/__tests__/manager-node-document.mocks";
import { openContentToolHost } from "./content-edit-tool-host";
import { afterEach, expect, it, vi } from "vitest";
import { INLINE_CONTENT_STORAGE_VERSION } from "@tau/db-schema";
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

it.each(["end", undefined])(
  "新建空笔记无需手动输入即可由 Agent 以 %s 插入标题并保存重开",
  async position => {
    const lib = await openContentToolHost(
      [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
      ipc
    );
    try {
      // 保持事故中的初始存储布局，不能依赖用户输入先触发拆块。
      expect(
        lib.fixture.db
          .prepare(
            "SELECT d.format_version,(SELECT COUNT(*) FROM content_document_blocks b WHERE b.content_id=d.content_id) AS blocks FROM content_documents d WHERE content_id=7"
          )
          .get()
      ).toEqual({ format_version: INLINE_CONTENT_STORAGE_VERSION, blocks: 0 });
      const original = await lib.current();
      const read = await lib.run("get_content_markdown", { contentId: 7 });
      const request = {
        target: { contentId: 7 },
        snapshotId: read.snapshotId,
        operations: [
          {
            op: "insert",
            locator: { kind: "block-id", blockId: original[0].collabId },
            ...(position ? { position } : {}),
            text: "\n# 新标题\n",
          },
        ],
      };
      expect(
        await lib.run("apply_content_edit_operations", { ...request, dryRun: true })
      ).toMatchObject({ success: true });
      expect(await lib.current()).toEqual(original);
      expect(await lib.run("apply_content_edit_operations", request)).toMatchObject({
        action: "applied",
      });
      await lib.reopen();
      const current = await lib.current();
      expect(current).toMatchObject([
        original[0],
        { type: "header", level: 1, children: [{ text: "新标题" }] },
      ]);
      expect(lib.diskContent()).toEqual(current);
    } finally {
      lib.stop();
    }
  }
);

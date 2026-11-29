import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppFeedbackInboxSnapshot } from "../../../../services/appFeedback";
import { markFeedbackSeen } from "../../../../services/appFeedback";
import {
  applyInboxSnapshot,
  loadFeedbackInbox,
  refreshFeedbackInbox,
  useFeedbackInboxStore,
} from "../inboxStore";
import { useReplyDraft } from "../useReplyDraft";
import type { CompressedImage } from "../image";

const invoke = vi.hoisted(() => vi.fn());
const compress = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, addPluginListener: vi.fn() }));
vi.mock("../image", () => ({ compressImage: compress }));

const snapshot = (revision: number, unread = true): AppFeedbackInboxSnapshot => ({
  revision,
  lastSyncedAt: 1,
  items: [
    {
      id: "feedback-a",
      kind: "bug",
      message: "原始问题",
      imageCount: 0,
      status: "done",
      createdAt: "2026-11-20T00:00:00.000Z",
      publicUpdatedAt: "2026-11-20T00:05:00.000Z",
      replies: [
        {
          id: "staff",
          author: "staff",
          body: "请补充复现步骤",
          requests: [],
          attachments: [],
          createdAt: "2026-11-20T00:03:00.000Z",
        },
      ],
      unread,
    },
  ],
});

beforeEach(() => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  invoke.mockReset();
  compress.mockReset();
  useFeedbackInboxStore.setState({ revision: -1, items: [], lastSyncedAt: null, loaded: false });
});
afterEach(() => vi.unstubAllGlobals());

it("迟到的缓存读取不能覆盖同步后标已读的快照，即使同步时间没有改变", async () => {
  let resolveRead!: (value: AppFeedbackInboxSnapshot) => void;
  invoke.mockImplementation(async (command: string) => {
    if (command === "app_feedback_inbox")
      return new Promise<AppFeedbackInboxSnapshot>(resolve => {
        resolveRead = resolve;
      });
    if (command === "app_feedback_mark_seen") return snapshot(3, false);
    if (command === "app_feedback_inbox_sync")
      return { snapshot: snapshot(2), notices: [], synced: true };
    throw new Error(`unexpected command: ${command}`);
  });
  const reading = loadFeedbackInbox();
  await refreshFeedbackInbox();
  await markFeedbackSeen("feedback-a").then(applyInboxSnapshot);
  resolveRead(snapshot(1));
  await reading;
  expect(useFeedbackInboxStore.getState().items[0].unread).toBe(false);
  expect(useFeedbackInboxStore.getState().revision).toBe(3);
});

it("打开列表和前台同步共享请求，发现的处理通知只发一次且不误用旧补充请求", async () => {
  let resolveSync!: (value: unknown) => void;
  const posted: { key: string; owner: string; body: string }[] = [];
  invoke.mockImplementation(async (command: string, payload: unknown) => {
    if (command === "app_feedback_inbox_sync")
      return new Promise(resolve => {
        resolveSync = resolve;
      });
    if (command === "plugin:local-notify|post") {
      posted.push(payload as (typeof posted)[number]);
      return;
    }
    throw new Error(`unexpected command: ${command}`);
  });
  const opening = refreshFeedbackInbox("open");
  const foreground = refreshFeedbackInbox("foreground");
  resolveSync({
    snapshot: snapshot(1),
    notices: [{ feedbackId: "feedback-a", kind: "done", message: "原始问题" }],
    synced: true,
  });
  await Promise.all([opening, foreground]);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ key: "feedback-a", owner: "feedback" });
  expect(posted[0].body).not.toContain("请补充复现步骤");
  expect(useFeedbackInboxStore.getState().items[0].status).toBe("done");
});

it("回复成功回执保留等待期间的新正文，只有日志的回复仍需离开确认", async () => {
  let draft!: ReturnType<typeof useReplyDraft>;
  function Probe() {
    draft = useReplyDraft("feedback-a", { includeLogs: false });
    return null;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Probe />));
    act(() => draft.setBody("已经提交"));
    const sent = draft.toReply();
    act(() => draft.setBody("等待时继续补充"));
    act(() => expect(draft.resetSubmitted(sent.clientRequestId)).toBe(false));
    expect(draft.body).toBe("等待时继续补充");
    const current = draft.toReply();
    act(() => expect(draft.resetSubmitted(current.clientRequestId)).toBe(true));
    act(() => draft.setIncludeLogs(true));
    expect(draft.ready).toBe(true);
    expect(draft.dirty).toBe(true);
  } finally {
    await act(async () => root.unmount());
  }
});

it("回复回执回收已发送截图，并保留发送期间仍在压缩的新截图", async () => {
  let draft!: ReturnType<typeof useReplyDraft>;
  function Probe() {
    draft = useReplyDraft("feedback-a", { includeLogs: false });
    return null;
  }
  vi.stubGlobal(
    "URL",
    class extends URL {
      static revokeObjectURL() {
        return undefined;
      }
    }
  );
  invoke.mockResolvedValue(1);
  const compressed: CompressedImage = {
    bytes: new Uint8Array([1]),
    type: "image/webp",
    previewUrl: "blob:old",
  };
  compress.mockResolvedValueOnce(compressed);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => {
      await draft.addImage(new Blob(["old"]));
    });
    const input = draft.toReply();
    let resolveImage!: (value: CompressedImage) => void;
    compress.mockImplementationOnce(
      () =>
        new Promise<CompressedImage>(resolve => {
          resolveImage = resolve;
        })
    );
    let adding!: Promise<boolean>;
    act(() => {
      draft.setBody("继续补充");
      adding = draft.addImage(new Blob(["new"]));
    });
    act(() => expect(draft.resetSubmitted(input.clientRequestId, input.imageIds)).toBe(false));
    await act(async () => {
      resolveImage({ ...compressed, previewUrl: "blob:new" });
      await adding;
    });
    expect(draft.body).toBe("继续补充");
    expect(draft.images.map(image => image.previewUrl)).toEqual(["blob:new"]);
    expect(draft.toReply().imageIds).not.toContain(input.imageIds[0]);
    act(() => draft.reset());
  } finally {
    await act(async () => root.unmount());
  }
});

import { Activity, StrictMode, act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor, createEditorKit, type EditorRef } from "@tau/editor";
import { NodeTree, type ScopedContentEdit } from "@tau/collaboration";
import { createTestDocument } from "@tau/collaboration/src/testing/node-document";
import { PageProvider } from "@/page/PageProvider";
import { definePage } from "@/page/definePage";
import { useScopedEditMarks } from "@/components/ContentEditor/ScopedEditMarks";
import { SuggestionViewBar } from "@/components/ContentEditor/SuggestionViewBar";
import {
  focusSuggestionInDocument,
  SUGGESTION_MARK_ATTR,
  useSuggestionFocus,
  type SuggestionActions,
} from "@/components/ContentReview/actions";
import { SuggestionCard } from "@/components/ContentReview/SuggestionCard";
import type { ContentSuggestion } from "@/types/content-suggestion";

const fixture = vi.hoisted(() => ({
  byId: new Map<string, ContentSuggestion>(),
}));

vi.mock("@/services/content-editing/suggestion-queries", () => ({
  useFocusedContentSuggestion: (
    contentId: number | undefined,
    suggestionId: string | undefined
  ) => {
    const match = suggestionId ? fixture.byId.get(suggestionId) : undefined;
    return {
      data: match && match.contentId === contentId ? match : null,
    };
  },
}));

definePage({
  key: "scoped-edit-marks-test-page",
  params: {},
  label: "test",
  component: () => null,
});

const roots: Array<{ root: Root; host: HTMLDivElement }> = [];

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
  useSuggestionFocus.getState().clear();
  fixture.byId.clear();
  vi.useRealTimers();
});

async function makeBlockSuggestion(contentId: number, docId: string, id: string) {
  const doc = await createTestDocument(
    {
      title: "测试文档",
      bannerBg: "",
      bannerPosition: "center",
      content: [
        { type: "paragraph", collabId: `${docId}-b1`, children: [{ text: "第一段" }] },
        { type: "paragraph", collabId: `${docId}-b2`, children: [{ text: "第二段" }] },
      ],
    },
    { documentId: docId, baselineId: "base-1", epoch: 0 }
  );
  const tree = new NodeTree(doc);
  const snapshot = tree.snapshot();
  tree.dispose();
  const applied: ScopedContentEdit = {
    kind: "blocks",
    id: `op-${id}`,
    left: null,
    right: null,
    expected: snapshot as never,
    nodes: [],
  };
  const suggestion: ContentSuggestion = {
    id,
    contentId,
    documentId: docId,
    baselineId: "base-1",
    epoch: 0,
    proposalId: `prop-${id}`,
    conversationKey: "conv-1",
    agentLabel: "助手",
    sequence: 1,
    kind: "edit",
    mode: "direct",
    edit: applied,
    applied,
    beforeText: "旧文",
    afterText: "第一段\n第二段",
    status: "accepted",
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.byId.set(id, suggestion);
  return { doc, snapshot, suggestion };
}

function mountHost() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  return { root, host };
}

const kit = createEditorKit({ extensions: [] });

function EditorHarness({
  contentId,
  doc,
  snapshot,
}: {
  contentId: number;
  doc: Awaited<ReturnType<typeof createTestDocument>>;
  snapshot: readonly unknown[];
}) {
  const editorRef = useRef<EditorRef>(null);
  const [tick, setTick] = useState(0);
  const marks = useScopedEditMarks(contentId, doc, undefined, { tick, content: snapshot }, () =>
    editorRef.current?.getEditor()
  );
  const activeView = marks.activeView;
  return (
    <DndProvider backend={HTML5Backend}>
      {activeView && (
        <SuggestionViewBar
          view={activeView}
          onExit={() => useSuggestionFocus.getState().clear(activeView.id)}
        />
      )}
      <Editor
        ref={editorRef}
        kit={kit}
        readonly={false}
        initValue={snapshot as never}
        onInit={() => setTick(n => n + 1)}
        decorate={marks.decorate}
        leafWrapper={marks.leafWrapper}
      />
    </DndProvider>
  );
}

describe("ScopedEditMarks 查看改动退场与生命周期清理", () => {
  // 事故回归：整块替换后进入查看改动态无显式退出入口且 Esc 无效，着色滞留直至重启
  it("提供显式退出按钮与 Esc 退场（含 PageProvider 浮层仲裁与独立窗口回退）", async () => {
    const { doc, snapshot } = await makeBlockSuggestion(11, "doc-11", "s-11");
    const { root, host } = mountHost();
    try {
      await act(async () =>
        root.render(
          <PageProvider initialKey="scoped-edit-marks-test-page">
            <EditorHarness contentId={11} doc={doc} snapshot={snapshot} />
          </PageProvider>
        )
      );

      await act(async () => useSuggestionFocus.getState().focus("s-11", "card"));
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-11"]`)).toHaveLength(2);
      const exitButton = host.querySelector<HTMLButtonElement>(
        '[data-suggestion-view-bar="s-11"] button'
      );
      expect(exitButton).not.toBeNull();

      await act(async () => exitButton?.click());
      expect(useSuggestionFocus.getState().focused).toBeNull();
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}]`)).toHaveLength(0);
      expect(host.querySelector("[data-suggestion-view-bar]")).toBeNull();

      // PageProvider 内按 Esc 退出查看态
      await act(async () => useSuggestionFocus.getState().focus("s-11", "card"));
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-11"]`)).toHaveLength(2);
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(useSuggestionFocus.getState().focused).toBeNull();
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}]`)).toHaveLength(0);

      // 无 PageProvider（独立编辑窗口）时 Esc 同样可退出
      await act(async () =>
        root.render(<EditorHarness contentId={11} doc={doc} snapshot={snapshot} />)
      );
      await act(async () => useSuggestionFocus.getState().focus("s-11", "card"));
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-11"]`)).toHaveLength(2);
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(useSuggestionFocus.getState().focused).toBeNull();
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}]`)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });

  // 事故回归：切页（Activity 隐藏）或重开正文后残留全局聚焦，返回仍满屏高亮；
  // 同时验证 StrictMode 双重 effect 不会误清，且从文档 A 跳去查看文档 B 的改动时不会误清 B。
  it("切页隐藏与卸载重挂清除聚焦，StrictMode 与跨文档换选不误清", async () => {
    const first = await makeBlockSuggestion(21, "doc-21", "s-21");
    const second = await makeBlockSuggestion(22, "doc-22", "s-22");
    const { root, host } = mountHost();
    try {
      await act(async () =>
        root.render(
          <StrictMode>
            <Activity mode="visible">
              <EditorHarness contentId={21} doc={first.doc} snapshot={first.snapshot} />
            </Activity>
          </StrictMode>
        )
      );

      await act(async () => useSuggestionFocus.getState().focus("s-21", "card"));
      expect(useSuggestionFocus.getState().focused?.id).toBe("s-21");
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-21"]`)).toHaveLength(2);

      // Activity 隐藏再回来：自动清除聚焦，不再残留着色
      await act(async () =>
        root.render(
          <StrictMode>
            <Activity mode="hidden">
              <EditorHarness contentId={21} doc={first.doc} snapshot={first.snapshot} />
            </Activity>
          </StrictMode>
        )
      );
      expect(useSuggestionFocus.getState().focused).toBeNull();
      await act(async () =>
        root.render(
          <StrictMode>
            <Activity mode="visible">
              <EditorHarness contentId={21} doc={first.doc} snapshot={first.snapshot} />
            </Activity>
          </StrictMode>
        )
      );
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}]`)).toHaveLength(0);

      // 卸载再重挂：同样清除
      await act(async () => useSuggestionFocus.getState().focus("s-21", "card"));
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-21"]`)).toHaveLength(2);
      await act(async () => root.render(<div />));
      expect(useSuggestionFocus.getState().focused).toBeNull();
      await act(async () =>
        root.render(<EditorHarness contentId={21} doc={first.doc} snapshot={first.snapshot} />)
      );
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}]`)).toHaveLength(0);

      // 查看文档 1 时直接跳转到文档 2 的改动：文档 1 隐藏不能误清文档 2 的新聚焦
      await act(async () => useSuggestionFocus.getState().focus("s-21", "card"));
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-21"]`)).toHaveLength(2);
      await act(async () => {
        useSuggestionFocus.getState().focus("s-22", "card");
        root.render(
          <>
            <Activity mode="hidden">
              <EditorHarness contentId={21} doc={first.doc} snapshot={first.snapshot} />
            </Activity>
            <Activity mode="visible">
              <EditorHarness contentId={22} doc={second.doc} snapshot={second.snapshot} />
            </Activity>
          </>
        );
      });
      expect(useSuggestionFocus.getState().focused?.id).toBe("s-22");
      expect(host.querySelectorAll(`[${SUGGESTION_MARK_ATTR}="s-22"]`)).toHaveLength(2);
    } finally {
      first.doc.destroy();
      second.doc.destroy();
    }
  });

  it("未打开目标正文时聚焦超时自动清理，避免稍后打开才冒出旧高亮", async () => {
    vi.useFakeTimers();
    focusSuggestionInDocument("orphan-suggestion");
    expect(useSuggestionFocus.getState().focused?.id).toBe("orphan-suggestion");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(useSuggestionFocus.getState().focused).toBeNull();
  });

  it("SuggestionCard 定位按钮在聚焦态点击退出查看而非重复聚焦", async () => {
    const { doc, suggestion } = await makeBlockSuggestion(31, "doc-31", "s-31");
    const onLocate = vi.fn();
    const actions: SuggestionActions = {
      busyOn: () => undefined,
      busy: false,
      accept: vi.fn(async () => true),
      reject: vi.fn(async () => true),
      rewrite: vi.fn(async () => true),
      continueEdit: vi.fn(async () => true),
      undo: vi.fn(async () => true),
      answer: vi.fn(async () => true),
    };
    const { root, host } = mountHost();
    try {
      await act(async () =>
        root.render(<SuggestionCard item={suggestion} actions={actions} onLocate={onLocate} />)
      );
      const card = host.querySelector<HTMLElement>('[data-suggestion-card="s-31"]');
      expect(card?.getAttribute("aria-current")).toBeNull();

      // 未聚焦时点击定位按钮触发 onLocate
      const locateButton = host.querySelector<HTMLButtonElement>("button[aria-pressed]");
      expect(locateButton?.getAttribute("aria-pressed")).toBe("false");
      await act(async () => locateButton?.click());
      expect(onLocate).toHaveBeenCalledTimes(1);

      // 聚焦态再点同一按钮直接退出，不再重复调用 onLocate
      await act(async () => useSuggestionFocus.getState().focus("s-31", "card"));
      expect(card?.getAttribute("aria-current")).toBe("true");
      expect(locateButton?.getAttribute("aria-pressed")).toBe("true");
      await act(async () => locateButton?.click());
      expect(useSuggestionFocus.getState().focused).toBeNull();
      expect(onLocate).toHaveBeenCalledTimes(1);
    } finally {
      doc.destroy();
    }
  });
});

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VLResource } from "@/types/vibe-learning";
import type { NotebookChatScope } from "../../useNotebookChatScope";
import { NotebookSearchDialog } from "../NotebookSearchDialog";
import {
  extractTranscriptTimeMs,
  resolveEffectiveSearchScope,
  splitHighlightSegments,
} from "../notebookSearch";

const grepMock = vi.hoisted(() => vi.fn());
const searchMock = vi.hoisted(() => vi.fn());

vi.mock("@/commands/vibe-learning", () => ({
  grepVLResourceContent: grepMock,
  searchVLContent: searchMock,
}));

const resources: VLResource[] = [
  {
    id: 1,
    projectId: 10,
    name: "Raft-Notes.md",
    resourceType: "md",
    sourceType: "local",
    markdownPath: "raft.md",
  } as VLResource,
  {
    id: 2,
    projectId: 10,
    name: "Lecture-6.mp4",
    resourceType: "video",
    sourceType: "local",
    markdownPath: "lec6.md",
  } as VLResource,
  {
    id: 3,
    projectId: 10,
    name: "Paxos.pdf",
    resourceType: "pdf",
    sourceType: "local",
    markdownPath: "paxos.md",
  } as VLResource,
];

function makeScope(selectedIds: number[], readyResources = resources): NotebookChatScope {
  const selectedSet = new Set(selectedIds);
  const selectedResources = readyResources.filter(r => selectedSet.has(r.id));
  return {
    readyResources,
    selectedResources,
    selectedResourceIds: selectedResources.map(r => r.id),
    isScoped: selectedResources.length < readyResources.length,
    isEmptySelection: selectedResources.length === 0,
    isSelected: id => selectedSet.has(id),
    isReady: r => Boolean(r.markdownPath),
    toggle: vi.fn(),
    selectAll: vi.fn(),
    clearAll: vi.fn(),
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  grepMock.mockReset();
  searchMock.mockReset();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("notebookSearch pure helpers", () => {
  it("空勾选范围自动回落全部已就绪资料并标记回落态", () => {
    const emptyScope = makeScope([]);
    const resolved = resolveEffectiveSearchScope(emptyScope, "scoped");
    expect(resolved.resourceIds).toBeUndefined();
    expect(resolved.fellBackToAll).toBe(true);
    expect(resolved.count).toBe(3);

    const partialScope = makeScope([1, 2]);
    expect(resolveEffectiveSearchScope(partialScope, "scoped").resourceIds).toEqual([1, 2]);
    expect(resolveEffectiveSearchScope(partialScope, "all").resourceIds).toBeUndefined();
  });

  it("媒体时间戳保留毫秒，后端命中始终按字面高亮", () => {
    expect(extractTranscriptTimeMs("[04:12] log matching check")).toBe(252000);
    expect(extractTranscriptTimeMs("[1:02:05.5] quorum lease")).toBe(3725500);
    expect(extractTranscriptTimeMs("[00:00.007] beginning")).toBe(7);
    expect(extractTranscriptTimeMs("plain text without timestamp")).toBeUndefined();
    for (const matched of ["Log", "[", "(?=a)", "(a+)+$|MARKER"]) {
      const text = `before ${matched} after`;
      const segments = splitHighlightSegments(text, matched);
      expect(segments.map(segment => segment.text).join("")).toBe(text);
      expect(segments.filter(segment => segment.match).map(segment => segment.text)).toEqual([
        matched,
      ]);
    }
    expect(splitHighlightSegments("unchanged", "")).toEqual([{ text: "unchanged", match: false }]);
    expect(splitHighlightSegments("unchanged", undefined)).toEqual([
      { text: "unchanged", match: false },
    ]);
  });
});

describe("NotebookSearchDialog", () => {
  it("支持精确/语义切换、范围切换、键盘直达并携带音视频 timeMs，且关闭重开保留上下文", async () => {
    grepMock.mockResolvedValue({
      success: true,
      query: "Log Matching",
      results: [
        {
          resourceId: 1,
          resourceName: "Raft-Notes.md",
          lineNumber: 84,
          startOffset: 1200,
          endOffset: 1212,
          matchedText: "Log Matching",
          preview: "Raft Log Matching Property guarantees consistency.",
        },
        {
          resourceId: 2,
          resourceName: "Lecture-6.mp4",
          lineNumber: 35,
          startOffset: 600,
          endOffset: 612,
          matchedText: "Log Matching",
          preview: "[18:42] When AppendEntries fails Log Matching check",
        },
      ],
    });
    searchMock.mockResolvedValue([
      {
        resourceId: 3,
        resourceName: "Paxos.pdf",
        content: "Multi-Paxos leader election",
        displayContent: "Multi-Paxos leader election",
        score: 0.92,
        chunkIndex: 4,
        chunkStartLine: 209,
        chunkEndLine: 218,
        startOffset: 4200,
        endOffset: 4320,
        headingPath: "§2.4 › Multi-Paxos",
      },
    ]);

    const onOpenChange = vi.fn();
    const onSelectHit = vi.fn();
    const scope = makeScope([1, 2]);

    const renderDialog = async (open: boolean, projectId = 10) => {
      await act(async () => {
        root.render(
          <NotebookSearchDialog
            open={open}
            onOpenChange={onOpenChange}
            projectId={projectId}
            mainDbName="main.db"
            resources={resources}
            scope={scope}
            onSelectHit={onSelectHit}
          />
        );
      });
    };

    await renderDialog(true);
    const input = document.body.querySelector<HTMLInputElement>("input[type='text']");
    if (!input) throw new Error("missing search input");

    // 输入关键词并触发防抖 grep（仅查已勾选 [1, 2]）
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Log Matching");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(grepMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 10,
        mainDbName: "main.db",
        query: "Log Matching",
        resourceIds: [1, 2],
        ignoreCase: true,
        isRegex: false,
      })
    );

    const options = document.body.querySelectorAll("[role='option']");
    expect(options).toHaveLength(2);

    // 方向键下移到第二条（视频转录）并按 Enter 直达，自动提取 timeMs
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSelectHit).toHaveBeenCalledWith(
      expect.objectContaining({
        databaseName: "main",
        projectId: 10,
        resourceId: 2,
        startLine: 35,
        timeMs: (18 * 60 + 42) * 1000,
      })
    );

    // 关闭后再重开：保留上次查询与命中，不重复发请求
    await renderDialog(false);
    await renderDialog(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(grepMock).toHaveBeenCalledTimes(1);
    expect(document.body.querySelectorAll("[role='option']")).toHaveLength(2);

    // 切到「语义混合」模式，验证调用 searchVLContent 并展示 headingPath
    const semanticTab = document.body.querySelectorAll<HTMLButtonElement>("[role='tab']")[1];
    await act(async () => {
      semanticTab?.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 10,
        query: "Log Matching",
        resourceIds: [1, 2],
      })
    );
    expect(document.body.textContent).toContain("§2.4 › Multi-Paxos");

    // 切换项目后清空旧查询上下文
    await renderDialog(true, 99);
    const nextInput = document.body.querySelector<HTMLInputElement>("input[type='text']");
    expect(nextInput?.value).toBe("");
    expect(document.body.querySelectorAll("[role='option']")).toHaveLength(0);
  });

  it("迟到的旧查询响应不会覆盖新查询结果", async () => {
    let resolveSlow: ((v: unknown) => void) | undefined;
    grepMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveSlow = resolve;
        })
    );
    grepMock.mockResolvedValueOnce({
      success: true,
      query: "new-term",
      results: [
        {
          resourceId: 1,
          resourceName: "Raft-Notes.md",
          lineNumber: 12,
          startOffset: 100,
          endOffset: 108,
          matchedText: "new-term",
          preview: "fresh new-term snippet",
        },
      ],
    });

    await act(async () => {
      root.render(
        <NotebookSearchDialog
          open={true}
          onOpenChange={vi.fn()}
          projectId={10}
          mainDbName="main.db"
          resources={resources}
          scope={makeScope([1, 2, 3])}
          onSelectHit={vi.fn()}
        />
      );
    });

    const input = document.body.querySelector<HTMLInputElement>("input[type='text']");
    if (!input) throw new Error("missing input");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

    await act(async () => {
      setter?.call(input, "old-term");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    await act(async () => {
      setter?.call(input, "new-term");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(document.body.textContent).toContain("fresh new-term snippet");

    // 旧查询此时返回，必须被丢弃
    await act(async () => {
      if (!resolveSlow) throw new Error("missing pending request");
      resolveSlow({
        success: true,
        query: "old-term",
        results: [
          {
            resourceId: 1,
            resourceName: "Raft-Notes.md",
            lineNumber: 1,
            startOffset: 0,
            endOffset: 8,
            matchedText: "old-term",
            preview: "stale old-term snippet",
          },
        ],
      });
    });

    expect(document.body.textContent).toContain("fresh new-term snippet");
    expect(document.body.textContent).not.toContain("stale old-term snippet");
  });
});

const response = (preview: string) => ({
  success: true,
  query: preview,
  results: [
    {
      resourceId: 1,
      resourceName: "Raft",
      lineNumber: 1,
      startOffset: 0,
      endOffset: 4,
      preview,
      matchedText: preview,
    },
  ],
});
const renderSearch = async (props: Partial<Parameters<typeof NotebookSearchDialog>[0]> = {}) => {
  await act(async () =>
    root.render(
      <NotebookSearchDialog
        open
        onOpenChange={() => undefined}
        projectId={10}
        mainDbName="main.db"
        resources={resources}
        scope={makeScope([1, 2, 3])}
        onSelectHit={() => undefined}
        {...props}
      />
    )
  );
};
const typeQuery = async (value: string) => {
  const input = document.body.querySelector<HTMLInputElement>("input[type='text']");
  if (!input) throw new Error("missing search input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
};
const elapseDebounce = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });

it("新词仍在防抖时旧响应不能写入，Enter 等待新结果后才能跳转", async () => {
  let finishOld: ((value: ReturnType<typeof response>) => void) | undefined;
  let finishNew: ((value: ReturnType<typeof response>) => void) | undefined;
  grepMock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finishOld = resolve;
      })
  );
  grepMock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finishNew = resolve;
      })
  );
  const onSelectHit = vi.fn();
  await renderSearch({ onSelectHit });
  await typeQuery("old");
  await elapseDebounce();
  const input = await typeQuery("new");
  await act(async () => finishOld?.(response("obsolete-response")));
  expect(document.body.querySelector("[role='option']")).toBeNull();
  await elapseDebounce();
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  );
  expect(onSelectHit).not.toHaveBeenCalled();
  await act(async () => finishNew?.(response("current-response")));
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  );
  expect(onSelectHit).toHaveBeenCalledWith(
    expect.objectContaining({ previewText: "current-response" })
  );
});

it("新查询已发出时 Enter 不会选中上一次完成的结果", async () => {
  grepMock.mockResolvedValueOnce(response("previous-result"));
  grepMock.mockImplementationOnce(() => new Promise(() => undefined));
  const onSelectHit = vi.fn();
  await renderSearch({ onSelectHit });
  await typeQuery("first");
  await elapseDebounce();
  const input = await typeQuery("second");
  await elapseDebounce();
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  );
  expect(onSelectHit).not.toHaveBeenCalled();
  expect(document.body.querySelector("[role='option']")).toBeNull();
});

it("Enter 立即搜索取消防抖，连续按键不重复发出同一请求", async () => {
  let finish: ((value: ReturnType<typeof response>) => void) | undefined;
  grepMock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await renderSearch();
  const input = await typeQuery("current");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await elapseDebounce();
  expect(grepMock).toHaveBeenCalledTimes(1);
  await act(async () => finish?.(response("current-result")));
  expect(document.body.querySelector("[role='option']")?.textContent).toContain("current-result");
});

it("关闭期间全部资料增删或勾选变化，重开按新范围重查", async () => {
  grepMock.mockResolvedValue(response("current-result"));
  await renderSearch();
  await typeQuery("term");
  await elapseDebounce();
  await renderSearch({ open: false });
  const added = [...resources, { ...resources[0], id: 4, name: "added.md" }];
  await renderSearch({ open: true, resources: added, scope: makeScope([1, 2, 3, 4], added) });
  expect(document.body.querySelector("[role='option']")).toBeNull();
  await elapseDebounce();
  expect(grepMock).toHaveBeenCalledTimes(2);
  const removed = added.filter(resource => resource.id !== 2);
  await renderSearch({ open: false, resources: removed, scope: makeScope([1, 3, 4], removed) });
  await renderSearch({ open: true, resources: removed, scope: makeScope([1, 3, 4], removed) });
  await elapseDebounce();
  expect(grepMock).toHaveBeenCalledTimes(3);
  await renderSearch({ open: false, scope: makeScope([1]) });
  await renderSearch({ scope: makeScope([1]) });
  await elapseDebounce();
  expect(grepMock).toHaveBeenLastCalledWith(expect.objectContaining({ resourceIds: [1] }));
});

it("关闭时在途响应失效，错误查询允许 Enter 重试", async () => {
  let finish: ((value: ReturnType<typeof response>) => void) | undefined;
  grepMock.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  searchMock.mockResolvedValue([]);
  await renderSearch();
  await typeQuery("term");
  await elapseDebounce();
  await renderSearch({ open: false });
  await act(async () => finish?.(response("obsolete-response")));
  grepMock.mockResolvedValueOnce({
    success: false,
    query: "term",
    results: [],
    error: "unavailable",
  });
  await renderSearch();
  await elapseDebounce();
  expect(document.body.querySelector("[role='option']")).toBeNull();
  grepMock.mockResolvedValueOnce(response("retry-result"));
  const input = document.body.querySelector("input");
  if (!input) throw new Error("missing search input");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  );
  expect(document.body.querySelector("[role='option']")?.textContent).toContain("retry-result");
});

it.each(["mode", "scope", "project", "database"] as const)(
  "切换 %s 后在途响应不能恢复旧命中",
  async change => {
    let finish: ((value: ReturnType<typeof response>) => void) | undefined;
    grepMock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    grepMock.mockResolvedValue(response("current-result"));
    searchMock.mockResolvedValue([]);
    await renderSearch();
    await typeQuery("term");
    await elapseDebounce();
    if (change === "mode") {
      const tab = document.body.querySelectorAll<HTMLButtonElement>("[role='tab']")[1];
      if (!tab) throw new Error("missing semantic tab");
      await act(async () => tab.click());
    } else if (change === "scope") await renderSearch({ scope: makeScope([1]) });
    else if (change === "project") await renderSearch({ projectId: 20 });
    else await renderSearch({ mainDbName: "other.db" });
    await act(async () => finish?.(response("obsolete-result")));
    expect(document.body.querySelector("[role='option']")).toBeNull();
    await elapseDebounce();
    if (change === "mode")
      expect(searchMock).toHaveBeenCalledWith(expect.objectContaining({ query: "term" }));
    else if (change === "scope")
      expect(grepMock).toHaveBeenLastCalledWith(expect.objectContaining({ resourceIds: [1] }));
    else expect(document.body.querySelector<HTMLInputElement>("input")?.value).toBe("");
  }
);

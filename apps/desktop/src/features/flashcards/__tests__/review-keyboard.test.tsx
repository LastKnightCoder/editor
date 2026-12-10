import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Flashcard, FlashcardOption } from "@/types";
import { CardFront } from "../components/review/CardFront";
import { useReviewKeyboard } from "../hooks/useReviewKeyboard";

import FlashcardBlank from "@/editor-extensions/flashcard-blank/components/FlashcardBlank";
import type { FlashcardBlankElement } from "@/editor-extensions/flashcard-blank/types";

// 宿主组件只验证自身逻辑，不挂载真实 Slate；对 flashcard-blank 节点转发真实复习组件以验证输入键盘隔离
vi.mock("@/services/editorKit", () => ({
  createDesktopKit: () => ({}),
  getContentKit: () => ({}),
  getDescriptionKit: () => ({}),
  getMarkdownFileKit: () => ({}),
  getSkillFileKit: () => ({}),
  getFlashcardKit: () => ({}),
  getArrowLabelKit: () => ({}),
}));
vi.mock("@tau/editor", () => ({
  InlineChromiumBugfix: () => null,
  Editor: ({ initValue }: { initValue?: unknown[] }) => {
    const render = (node: unknown, idx: number): ReactNode => {
      const el = node as { type?: string; children?: unknown[] };
      if (el?.type === "flashcard-blank") {
        return (
          <FlashcardBlank
            key={idx}
            attributes={{ "data-slate-node": "element", ref: null } as never}
            element={el as unknown as FlashcardBlankElement}
          >
            {null}
          </FlashcardBlank>
        );
      }
      return el?.children?.map(render) ?? null;
    };
    return <>{initValue?.map(render)}</>;
  },
}));
vi.mock("@/components/ErrorBoundary", () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/editor-extensions/flashcard-blank", () => ({ default: class {} }));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("../overlay", () => ({ overlayOpen: () => false, MOD: "Ctrl+" }));

const actions = {
  submit: vi.fn(),
  rate: vi.fn().mockResolvedValue(undefined),
  undo: vi.fn().mockResolvedValue(undefined),
  suspend: vi.fn(),
  pickOption: vi.fn(),
  onEdit: vi.fn(),
};
let root: Root;
let host: HTMLDivElement;
let revealed: boolean;
let card: Flashcard;
let displayOptions: FlashcardOption[] | undefined;

function Probe() {
  useReviewKeyboard({
    card,
    displayOptions,
    revealed,
    suggestion: "normal",
    busy: false,
    ...actions,
  });
  return (
    <CardFront
      card={card}
      options={displayOptions}
      answer={{}}
      revealed={false}
      hintShown={false}
      onShowHint={() => undefined}
      onAnswer={() => undefined}
      onPick={actions.pickOption}
      onSubmit={actions.submit}
    />
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  revealed = false;
  displayOptions = undefined;
  card = {
    id: 1,
    deckId: 1,
    type: "qa",
    prompt: [],
    detail: [],
    data: {},
    tags: [],
    difficulty: "standard",
    dueTime: 0,
    lastReviewTime: null,
    reviewCount: 0,
    memoryStability: null,
    memoryDifficulty: null,
    status: "new",
    references: [],
    createTime: 0,
    updateTime: 0,
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function answerField() {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  if (!field) throw new Error("作答输入框未渲染");
  return field;
}

describe("作答输入的快捷键边界", () => {
  it.each(["qa", "cloze"] as const)("%s 输入中的空格、字母、数字与撤销不进入外层", async type => {
    card = {
      ...card,
      type,
      prompt:
        type === "cloze"
          ? ([
              {
                type: "flashcard-blank",
                blankId: "blank",
                answer: "答案",
                children: [{ text: "" }],
              },
            ] as unknown as Flashcard["prompt"])
          : [],
    };
    await act(async () => root.render(<Probe />));
    const field = answerField();
    field.focus();
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    try {
      for (const key of [" ", "a", "e", "s", "1", "2", "3", "4"]) {
        expect(press(field, key).defaultPrevented).toBe(false);
      }
      press(field, "z", { ctrlKey: true });
      press(field, "z", { metaKey: true });
      expect(outer).not.toHaveBeenCalled();
      for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
      press(field, "Escape");
      expect(outer).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", outer);
    }
  });

  it("问答保留普通回车换行与 Ctrl+Enter 提交，输入法确认不提交", () => {
    const field = answerField();
    field.focus();
    expect(press(field, "Enter").defaultPrevented).toBe(false);
    press(field, "Enter", { ctrlKey: true, isComposing: true });
    expect(actions.submit).not.toHaveBeenCalled();
    press(field, "Enter", { ctrlKey: true });
    expect(actions.submit).toHaveBeenCalledTimes(1);
  });

  it("事件目标被转发到窗口时仍以输入焦点为准，失焦后恢复复习快捷键", async () => {
    const field = answerField();
    field.focus();
    revealed = true;
    await act(async () => root.render(<Probe />));
    for (const key of [" ", "1", "e", "s"]) press(window, key);
    press(window, "z", { ctrlKey: true });
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    field.blur();
    press(window, " ");
    expect(actions.rate).toHaveBeenCalledWith("normal");
  });

  it("选项打乱后按 A/B 快捷键选中当前展示序对应的选项而非原序", async () => {
    const raw: FlashcardOption[] = [
      { id: "orig-a", label: "原 A", isCorrect: true },
      { id: "orig-b", label: "原 B", isCorrect: false },
    ];
    card = { ...card, type: "single-choice", data: { options: raw } };
    displayOptions = [raw[1], raw[0]];
    await act(async () => root.render(<Probe />));
    press(window, "a");
    press(window, "b");
    expect(actions.pickOption).toHaveBeenNthCalledWith(1, "orig-b");
    expect(actions.pickOption).toHaveBeenNthCalledWith(2, "orig-a");
  });
});

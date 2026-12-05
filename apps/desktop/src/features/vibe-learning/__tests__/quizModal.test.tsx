import { desktopLocaleSource } from "@/app/i18n/runtime";
import { notebookTranslator, type NotebookMessageKey } from "../i18n";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateVLQuizRecordInput, VLQuizItem, VLQuizSet } from "@/types";

const flashcards = vi.hoisted(() => ({ decks: vi.fn(), cards: vi.fn(), import: vi.fn() }));
vi.mock("@/commands/flashcard", () => ({
  listFlashcardDecks: flashcards.decks,
  listFlashcards: flashcards.cards,
  importQuizFlashcards: flashcards.import,
}));
beforeEach(() => {
  flashcards.decks.mockReset().mockResolvedValue([]);
  flashcards.cards.mockReset().mockResolvedValue([]);
  flashcards.import.mockReset();
});

const { save, questions } = vi.hoisted(() => ({
  save: vi.fn(async (input: CreateVLQuizRecordInput) => ({ ...input, id: 1, createTime: 0 })),
  questions: new Map<number, VLQuizItem[]>(),
}));
vi.mock("../quizQueries", () => ({
  useQuizMutations: () => ({ createRecord: save }),
  useQuizItems: (quizSetId: number) => ({
    isSuccess: true,
    isFetching: false,
    isError: false,
    items: questions.get(quizSetId) ?? [
      {
        id: quizSetId,
        quizSetId,
        type: "boolean",
        prompt: [],
        detail: [],
        data: { booleanAnswer: true },
        tags: [],
        difficulty: "standard",
        sortOrder: 0,
        createTime: 0,
        updateTime: 0,
      },
    ],
  }),
}));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("../components/quiz/RichTextRenderer", () => ({ default: () => <p>题目</p> }));

import QuizTestModal from "../views/VibeLearningView/generate/apps/QuizTestModal";

const quiz = (id: number, projectId: number): VLQuizSet => ({
  id,
  projectId,
  name: `测验 ${id}`,
  description: "",
  emoji: "",
  resourceIds: [],
  prompt: null,
  itemCount: 1,
  createTime: 0,
  updateTime: 0,
});

describe("测验弹窗接线", () => {
  it.each(["boolean", "cloze"] as const)(
    "%s 答题后切换多选和问答题，答案按题隔离且回看不丢失",
    async firstType => {
      // 事故回归：切题首帧曾把上一题的布尔值或填空对象当成多选数组渲染。
      save.mockClear();
      const base: VLQuizItem = {
        id: 1,
        quizSetId: 21,
        type: firstType,
        prompt: [],
        detail: [],
        data: { booleanAnswer: false },
        tags: [],
        difficulty: "standard",
        sortOrder: 0,
        createTime: 0,
        updateTime: 0,
      };
      if (firstType === "cloze") {
        base.prompt = [
          {
            type: "flashcard-blank",
            blankId: "word",
            placeholder: "",
            answer: "hello",
            uuid: "blank-word",
            children: [{ type: "formatted", text: "" }],
          },
          {
            type: "flashcard-blank",
            blankId: "subject",
            placeholder: "",
            answer: "world",
            uuid: "blank-subject",
            children: [{ type: "formatted", text: "" }],
          },
        ];
      }
      questions.set(21, [
        base,
        {
          ...base,
          id: 2,
          type: "multiple-choice",
          prompt: [],
          data: {
            options: [
              { id: "a", label: "选项 A", isCorrect: true },
              { id: "b", label: "选项 B", isCorrect: true },
              { id: "c", label: "选项 C", isCorrect: false },
            ],
          },
        },
        { ...base, id: 3, type: "qa", prompt: [], data: { answer: "hello" } },
      ]);
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const button = (label: string) => {
        const element = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
          item => item.textContent?.trim() === label
        );
        if (!(element instanceof HTMLButtonElement)) throw new Error(`未找到操作：${label}`);
        return element;
      };
      const action = (key: NotebookMessageKey) => button(notebookTranslator.t(key));
      const fill = (input: HTMLInputElement | HTMLTextAreaElement | null, value: string) => {
        if (!input) throw new Error("未找到答题输入框");
        const prototype =
          input instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      try {
        await act(async () =>
          root.render(<QuizTestModal open quizSet={quiz(21, 7)} onClose={() => undefined} />)
        );
        await act(async () => {
          if (firstType === "boolean") action("quiz.false").click();
          else {
            const inputs = document.querySelectorAll<HTMLInputElement>('[role="dialog"] input');
            fill(inputs[0], "hello");
            fill(inputs[1], "world");
          }
        });
        await act(async () => action("quiz.submit").click());
        await act(async () => action("quiz.next").click());
        expect(action("quiz.submit").disabled).toBe(true);
        await act(async () => button("选项 A").click());
        await act(async () => button("选项 B").click());
        await act(async () => button("选项 C").click());
        await act(async () => button("选项 C").click());
        await act(async () => action("quiz.submit").click());
        await act(async () => action("quiz.previous").click());
        if (firstType === "boolean") expect(action("quiz.false").disabled).toBe(true);
        else {
          const inputs = document.querySelectorAll<HTMLInputElement>('[role="dialog"] input');
          expect(inputs[0]?.value).toBe("hello");
          expect(inputs[1]?.value).toBe("world");
        }
        await act(async () => action("quiz.next").click());
        expect(button("选项 A").disabled).toBe(true);
        await act(async () => action("quiz.next").click());
        expect(action("quiz.submit").disabled).toBe(true);
        await act(async () => fill(document.querySelector('[role="dialog"] textarea'), "hello"));
        await act(async () => action("quiz.submit").click());
        expect(action("quiz.finish").disabled).toBe(true);
        await act(async () => action("quiz.markCorrect").click());
        expect(action("quiz.finish").disabled).toBe(false);
        await act(async () => action("quiz.finish").click());
        expect(save).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: 7,
            quizSetId: 21,
            score: 100,
            answers: [
              expect.objectContaining({
                itemId: 1,
                userAnswer: firstType === "boolean" ? false : { word: "hello", subject: "world" },
              }),
              expect.objectContaining({ itemId: 2, userAnswer: ["a", "b"] }),
              expect.objectContaining({ itemId: 3, userAnswer: "hello" }),
            ],
          })
        );
      } finally {
        await act(async () => root.unmount());
        host.remove();
        questions.delete(21);
      }
    }
  );

  it("两个项目弹窗换语后保留各自作答，提交保存自己的项目身份", async () => {
    save.mockClear();
    const originalLocale = desktopLocaleSource.getSnapshot();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const find = (index: number, key: NotebookMessageKey) => {
      const text = notebookTranslator.t(key);
      const dialog = document.querySelectorAll('[role="dialog"]')[index];
      const button = Array.from(dialog?.querySelectorAll("button") ?? []).find(
        item => item.textContent?.trim() === text
      );
      if (!button) throw new Error(`未找到第 ${index} 个弹窗操作：${text}`);
      return button;
    };
    try {
      await act(async () =>
        root.render(
          <>
            <QuizTestModal open quizSet={quiz(11, 7)} onClose={() => undefined} />
            <QuizTestModal open quizSet={quiz(12, 8)} onClose={() => undefined} />
          </>
        )
      );
      await act(async () => {
        await vi.waitFor(() =>
          expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2)
        );
      });
      await act(async () => find(0, "quiz.true").click());
      await act(async () => find(1, "quiz.false").click());
      const firstSubmit = find(0, "quiz.submit"),
        secondSubmit = find(1, "quiz.submit");
      for (const locale of ["zh-TW", "en-US"]) {
        await act(async () => desktopLocaleSource.setLocale(locale));
        expect(find(0, "quiz.submit")).toBe(firstSubmit);
        expect(find(1, "quiz.submit")).toBe(secondSubmit);
        expect(firstSubmit.disabled).toBe(false);
        expect(secondSubmit.disabled).toBe(false);
        expect(save).not.toHaveBeenCalled();
      }
      await act(async () => find(0, "quiz.submit").click());
      await act(async () => find(1, "quiz.submit").click());
      await act(async () => find(0, "quiz.finish").click());
      await act(async () => find(1, "quiz.finish").click());
      expect(save).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ projectId: 7, quizSetId: 11, score: 100 })
      );
      expect(save).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ projectId: 8, quizSetId: 12, score: 0 })
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      desktopLocaleSource.setLocale(originalLocale);
    }
  });

  // 回归：问答题必须由用户自评对错，选择「没答对」时成绩计 0 分而非恒定满分。
  it("问答题自评选择没答对时成绩按错题计分", async () => {
    save.mockClear();
    questions.set(31, [
      {
        id: 101,
        quizSetId: 31,
        type: "qa",
        prompt: [],
        detail: [],
        data: { answer: "标准答案" },
        tags: [],
        difficulty: "standard",
        sortOrder: 0,
        createTime: 0,
        updateTime: 0,
      },
    ]);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const action = (key: NotebookMessageKey) => {
      const label = notebookTranslator.t(key);
      const element = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
        item => item.textContent?.trim() === label
      );
      if (!(element instanceof HTMLButtonElement)) throw new Error(`未找到操作：${label}`);
      return element;
    };
    try {
      await act(async () =>
        root.render(<QuizTestModal open quizSet={quiz(31, 9)} onClose={() => undefined} />)
      );
      const textarea = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
      if (!textarea) throw new Error("未找到问答题输入框");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          textarea,
          "随便填的"
        );
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => action("quiz.submit").click());
      expect(action("quiz.finish").disabled).toBe(true);
      await act(async () => action("quiz.markWrong").click());
      expect(action("quiz.finish").disabled).toBe(false);
      await act(async () => action("quiz.finish").click());

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: 9,
          quizSetId: 31,
          correctCount: 0,
          score: 0,
          answers: [expect.objectContaining({ itemId: 101, isCorrect: false, score: 0 })],
        })
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      questions.delete(31);
    }
  });

  it("答完题后点击定位原文触发挂起并保留会话进度，恢复后交卷展示错题复盘", async () => {
    save.mockClear();
    const citation = {
      databaseName: "main.db",
      projectId: 9,
      resourceId: 42,
      startLine: 18,
      endLine: 26,
      label: "Raft L18–26",
      previewText: "Leader 选举需要获得多数票",
    };
    questions.set(41, [
      {
        id: 201,
        quizSetId: 41,
        type: "boolean",
        prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "Raft 需要多数票" }] }],
        detail: [],
        data: {
          booleanAnswer: true,
          explanation: "只有获得多数节点投票才能成为 Leader。",
          citations: [citation],
        },
        tags: [],
        difficulty: "standard",
        sortOrder: 0,
        createTime: 0,
        updateTime: 0,
      },
    ]);
    const onSuspend = vi.fn();
    const onLocateCitation = vi.fn();
    const onAskAi = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const action = (key: NotebookMessageKey) => {
      const label = notebookTranslator.t(key);
      const element = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
        item => item.textContent?.trim() === label
      );
      if (!(element instanceof HTMLButtonElement)) throw new Error(`未找到操作：${label}`);
      return element;
    };
    const renderModal = (suspended: boolean) => (
      <QuizTestModal
        open
        suspended={suspended}
        quizSet={quiz(41, 9)}
        onClose={() => undefined}
        onSuspend={onSuspend}
        onLocateCitation={onLocateCitation}
        onAskAi={onAskAi}
      />
    );
    try {
      await act(async () => root.render(renderModal(false)));
      // 故意答错，验证解析区溯源 + 挂起恢复 + 交卷错题复盘
      await act(async () => action("quiz.false").click());
      await act(async () => action("quiz.submit").click());
      await act(async () => action("quiz.locateSource").click());

      expect(onSuspend).toHaveBeenCalledWith(
        expect.objectContaining({ quizSetId: 41, current: 1, total: 1, step: "testing" })
      );
      expect(onLocateCitation).toHaveBeenCalledWith(citation);

      // 挂起后再恢复：保留原已答状态，直接可交卷
      await act(async () => root.render(renderModal(true)));
      await act(async () => root.render(renderModal(false)));
      await act(async () => action("quiz.finish").click());

      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: 9, quizSetId: 41, correctCount: 0, score: 0 })
      );
      // 结果页出现错题复盘与对应「就这题问 AI」入口
      await act(async () => action("quiz.askAi").click());
      expect(onAskAi).toHaveBeenCalledWith(
        expect.objectContaining({
          resourceId: 42,
          sourceName: "测验 41",
        })
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      questions.delete(41);
    }
  });
});

it("问答提交后未自评也能带着真实答案问 AI，挂起恢复后仍需自评才能交卷", async () => {
  const base: VLQuizItem = {
    id: 501,
    quizSetId: 51,
    type: "qa",
    prompt: [],
    detail: [],
    data: { answer: "reference" },
    tags: [],
    difficulty: "standard",
    sortOrder: 0,
    createTime: 0,
    updateTime: 0,
  };
  questions.set(51, [base]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const ask = vi.fn();
  const action = (key: NotebookMessageKey) => {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
    ).find(node => node.textContent?.trim() === notebookTranslator.t(key));
    if (!button) throw new Error(`未找到操作：${key}`);
    return button;
  };
  const render = (open: boolean, suspended: boolean) => (
    <QuizTestModal
      open={open}
      suspended={suspended}
      quizSet={quiz(51, 9)}
      onClose={() => undefined}
      onSuspend={() => undefined}
      onAskAi={ask}
    />
  );
  try {
    await act(async () => root.render(render(true, false)));
    const input = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
    if (!input) throw new Error("未找到答题输入框");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "my pending answer"
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => action("quiz.submit").click());
    await act(async () => action("quiz.askAi").click());
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("my pending answer") })
    );
    await act(async () => root.render(render(true, true)));
    await act(async () => root.render(render(true, false)));
    expect(action("quiz.finish").disabled).toBe(true);
    await act(async () => action("quiz.markCorrect").click());
    expect(action("quiz.finish").disabled).toBe(false);
    // 回归：挂起时关闭不会再触发退场回调，清理不能只依赖 onAfterClose。
    await act(async () => root.render(render(true, true)));
    await act(async () => root.render(render(false, true)));
    await act(async () => root.render(render(true, false)));
    expect(action("quiz.submit").disabled).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    questions.delete(51);
  }
});

it("导入完成后迟到快照不能清掉已导入态，切牌组不沿用旧牌组状态", async () => {
  let resolveInitial: ((value: unknown[]) => void) | undefined;
  flashcards.decks.mockResolvedValue([
    { id: 9, name: "Notebook" },
    { id: 10, name: "Other" },
  ]);
  flashcards.cards
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveInitial = resolve;
        })
    )
    .mockResolvedValue([]);
  flashcards.import.mockResolvedValue({
    deck: { id: 9, name: "Notebook" },
    createdDeck: false,
    importedIds: [45],
    skippedCount: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const action = (key: NotebookMessageKey) => {
    const button = [...document.querySelectorAll("[role='dialog'] button")].find(
      el => el.textContent?.trim() === notebookTranslator.t(key)
    );
    if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing ${key}`);
    return button;
  };
  try {
    await act(async () =>
      root.render(
        <QuizTestModal
          open
          quizSet={quiz(45, 7)}
          mainDbName="main.db"
          notebookTitle="Notebook"
          onClose={() => undefined}
        />
      )
    );
    await act(async () => action("quiz.false").click());
    await act(async () => action("quiz.submit").click());
    await act(async () => action("quiz.finish").click());
    expect(flashcards.cards).toHaveBeenCalledTimes(1);
    await act(async () => action("quiz.flashcardAddSingle").click());
    await act(async () => resolveInitial?.([]));
    expect(document.body.textContent).toContain(notebookTranslator.t("quiz.flashcardAdded"));
    const trigger = [
      ...document.querySelectorAll<HTMLButtonElement>("button[aria-haspopup='dialog']"),
    ].find(button =>
      button.textContent?.includes(notebookTranslator.t("quiz.flashcardAllWrongAdded"))
    );
    if (!trigger) throw new Error("missing import chooser");
    await act(async () => trigger.click());
    const select = document.querySelector<HTMLSelectElement>("#vl-quiz-flashcard-deck");
    if (!select) throw new Error("missing deck selector");
    await act(async () => {
      select.value = "10";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(action("quiz.flashcardAddSingle").disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

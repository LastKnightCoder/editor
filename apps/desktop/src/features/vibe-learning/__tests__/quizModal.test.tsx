import { desktopLocaleSource } from "@/app/i18n/runtime";
import { notebookTranslator, type NotebookMessageKey } from "../i18n";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { CreateVLQuizRecordInput, VLQuizItem, VLQuizSet } from "@/types";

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
});

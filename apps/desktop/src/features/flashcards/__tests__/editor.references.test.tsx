import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Flashcard, FlashcardReferenceInput } from "@/types";
import { flashcardsTranslator } from "../i18n";
import type { FlashcardMutations } from "../queries";
import type { FormState } from "../editorModel";

vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("../components/CardEditorProperties", () => ({ CardEditorProperties: () => null }));
vi.mock("../components/CardEditorContent", () => ({
  CardEditorContent: ({
    form,
    patch,
  }: {
    form: FormState;
    patch: (value: Partial<FormState>) => void;
  }) => (
    <div>
      <output>{JSON.stringify(form.references)}</output>
      <button
        onClick={() =>
          patch({
            prompt: [{ type: "paragraph", children: [{ type: "formatted", text: "问题" }] }],
          })
        }
      >
        填写题干
      </button>
    </div>
  ),
}));

import { CardEditorDialog } from "../components/CardEditorDialog";

describe("跨域制卡来源", () => {
  it("参考资料加载失败不挂载可写表单，重试成功后才允许保存原正文", async () => {
    const content = [
      { type: "paragraph", children: [{ type: "formatted", text: "应保留的参考正文" }] },
    ] as Flashcard["prompt"];
    const card: Flashcard = {
      id: 1,
      deckId: 1,
      type: "qa",
      prompt: content,
      detail: [],
      data: { answer: "答案" },
      tags: [],
      difficulty: "standard",
      dueTime: 0,
      lastReviewTime: null,
      reviewCount: 0,
      memoryStability: null,
      memoryDifficulty: null,
      status: "new",
      createTime: 0,
      updateTime: 0,
      references: [
        {
          id: 1,
          cardId: 1,
          contentId: 1,
          refType: "custom",
          title: "参考",
          hasContent: true,
          createTime: 0,
          updateTime: 0,
        },
      ],
    };
    const getCard = vi
      .fn()
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce({
        ...card,
        references: [{ ...card.references[0], content: { content } }],
      });
    const updateCard = vi.fn();
    const mutations = { getCard, updateCard } as unknown as FlashcardMutations;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (key: "ui.save" | "ui.retry") => {
      const target = [...document.querySelectorAll("button")].find(
        node => node.textContent === flashcardsTranslator.t(key)
      );
      if (!target) throw new Error(`Missing action: ${key}`);
      return target;
    };
    try {
      await act(async () =>
        root.render(
          <CardEditorDialog
            open
            card={card}
            decks={[]}
            defaultDeckId={1}
            now={0}
            mutations={mutations}
            onClose={() => undefined}
            onDelete={() => undefined}
          />
        )
      );
      expect(container.querySelector("output") ?? document.querySelector("output")).toBeNull();
      expect(button("ui.save").disabled).toBe(true);
      await act(async () => button("ui.save").click());
      expect(updateCard).not.toHaveBeenCalled();
      await act(async () => button("ui.retry").click());
      expect(button("ui.save").disabled).toBe(false);
      const references = JSON.parse(document.querySelector("output")?.textContent ?? "[]");
      expect(references[0].customContent).toEqual(content);
      await act(async () => button("ui.save").click());
      expect(updateCard).toHaveBeenCalledWith(
        expect.objectContaining({
          references: [expect.objectContaining({ customContent: content })],
        })
      );
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
  it("首次保存及连续制卡均保留原文引用", async () => {
    const reference: FlashcardReferenceInput = { refType: "content", contentId: 42, title: "原文" };
    const createCards = vi.fn(async () => [{ id: 1 }]);
    const mutations = { createCards } as unknown as FlashcardMutations;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const click = (text: string) => {
      const button = Array.from(document.querySelectorAll("button")).find(
        item => item.textContent === text
      );
      if (!button) throw new Error(`未找到操作：${text}`);
      button.click();
    };
    try {
      await act(async () =>
        root.render(
          <CardEditorDialog
            open
            card={null}
            decks={[]}
            defaultDeckId={1}
            now={0}
            mutations={mutations}
            onClose={() => undefined}
            onDelete={() => undefined}
            initialReferences={[reference]}
          />
        )
      );
      const initialReferences = JSON.parse(document.querySelector("output")?.textContent ?? "[]");
      expect(initialReferences).toEqual([expect.objectContaining(reference)]);
      expect(initialReferences[0].formId).toEqual(expect.any(String));
      await act(async () => {
        click("填写题干");
      });
      await act(async () => {
        click("保存并新建");
      });
      expect(createCards).toHaveBeenCalledWith([
        expect.objectContaining({ deckId: 1, references: [reference] }),
      ]);
      const nextReferences = JSON.parse(document.querySelector("output")?.textContent ?? "[]");
      expect(nextReferences).toEqual([expect.objectContaining(reference)]);
      expect(nextReferences[0].formId).not.toBe(initialReferences[0].formId);
      await act(async () => {
        click("填写题干");
      });
      await act(async () => {
        click("保存");
      });
      expect(createCards).toHaveBeenCalledTimes(2);
      expect(createCards.mock.calls[1]).toEqual([
        [expect.objectContaining({ references: [reference] })],
      ]);
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

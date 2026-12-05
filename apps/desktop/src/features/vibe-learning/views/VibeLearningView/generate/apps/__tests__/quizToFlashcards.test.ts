import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Flashcard, VLQuizItem, VLResource } from "@/types";
import {
  buildFlashcardInputFromQuizItem,
  importQuizItemsToFlashcardDeck,
} from "../quizToFlashcards";

import { judgeAnswer, blanksOf, type ReviewAnswer } from "@/features/flashcards/model";
import { parseTextWithBlanks } from "@/utils/flashcard";
import { currentCommandScope, rememberDatabaseConnection } from "@/services/command-context";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@/electron", async importOriginal => ({
  ...(await importOriginal<typeof import("@/electron")>()),
  invoke: invokeMock,
}));

const makeQuizItem = (id: number): VLQuizItem => ({
  id,
  quizSetId: 3,
  type: "single-choice",
  prompt: [{ type: "paragraph", children: [{ type: "formatted", text: `Question ${id}` }] }],
  detail: [],
  data: {
    options: [
      { id: "a", label: "A", isCorrect: true },
      { id: "b", label: "B", isCorrect: false },
    ],
    explanation: `Explanation ${id}`,
    citations: [{ resourceId: 12, startLine: 84 }],
  },
  tags: ["raft"],
  difficulty: "standard",
  sortOrder: id,
  createTime: 1,
  updateTime: 1,
});

beforeEach(() => {
  invokeMock.mockReset();
});

describe("quizToFlashcards", () => {
  it("无损映射测验题载荷，补齐 citations 上下文并记录 sourceQuizItemId", () => {
    const item = makeQuizItem(101);
    const payload = buildFlashcardInputFromQuizItem(item, {
      databaseName: "main.db",
      projectId: 7,
      resources: [{ id: 12, name: "Raft-Thesis.md" } as VLResource],
    });

    expect(payload).toMatchObject({
      type: "single-choice",
      tags: ["raft"],
      difficulty: "standard",
      data: {
        explanation: "Explanation 101",
        sourceQuizItemId: 101,
        citations: [
          {
            databaseName: "main",
            projectId: 7,
            resourceId: 12,
            resourceName: "Raft-Thesis.md",
            startLine: 84,
          },
        ],
      },
    });
  });

  it("绑定发起库的单次导入命令，不受等待期间切库影响", async () => {
    rememberDatabaseConnection({ databaseName: "main.db", connectionId: "main-connection" });
    let finish: ((value: unknown) => void) | undefined;
    const scopes: unknown[] = [];
    invokeMock.mockImplementation(() => {
      scopes.push(currentCommandScope());
      return new Promise(resolve => {
        finish = resolve;
      });
    });
    const item = makeQuizItem(101);
    const pending = importQuizItemsToFlashcardDeck({
      items: [item],
      targetDeck: { kind: "create", name: "Notebook" },
      context: { databaseName: "main.db", projectId: 7 },
    });
    rememberDatabaseConnection({ databaseName: "other.db", connectionId: "other-connection" });
    if (!finish) throw new Error("missing pending import");
    finish({
      deck: { id: 9, name: "Notebook" },
      createdDeck: true,
      importedIds: [101],
      skippedCount: 0,
    });
    const result = await pending;
    expect(result.importedIds).toEqual([101]);
    expect(scopes).toEqual([
      expect.objectContaining({ databaseName: "main.db", connectionId: "main-connection" }),
    ]);
    expect(invokeMock).toHaveBeenCalledWith(
      "flashcard:import-quiz",
      expect.objectContaining({
        targetDeck: { kind: "create", name: "Notebook" },
        cards: [
          expect.objectContaining({ data: expect.objectContaining({ sourceQuizItemId: 101 }) }),
        ],
      })
    );
  });

  it("五种题型转换后保留真实复习判题契约及填空节点身份", () => {
    const cases: Array<[VLQuizItem["type"], VLQuizItem["data"], ReviewAnswer, boolean | null]> = [
      [
        "single-choice",
        { options: [{ id: "a", label: "A", isCorrect: true }] },
        { single: "a" },
        true,
      ],
      [
        "multiple-choice",
        {
          options: [
            { id: "a", label: "A", isCorrect: true },
            { id: "b", label: "B", isCorrect: true },
          ],
        },
        { multi: ["b", "a"] },
        true,
      ],
      ["boolean", { booleanAnswer: false }, { bool: false }, true],
      ["qa", { answer: "Raft" }, { qa: "Raft" }, null],
      ["cloze", {}, {}, true],
    ];
    for (const [type, data, answer, expected] of cases) {
      const item = { ...makeQuizItem(101), type, data };
      if (type === "cloze") {
        item.prompt = parseTextWithBlanks("Consensus uses {{blank:Raft}}");
        const blank = blanksOf(item.prompt)[0];
        if (!blank) throw new Error("missing source blank");
        answer.cloze = { [blank.blankId]: "Raft" };
      }
      const input = buildFlashcardInputFromQuizItem(item);
      const card: Flashcard = {
        ...input,
        id: 1,
        deckId: 9,
        detail: input.detail ?? [],
        tags: input.tags ?? [],
        difficulty: input.difficulty ?? "standard",
        status: "new",
        dueTime: 0,
        lastReviewTime: null,
        reviewCount: 0,
        memoryStability: null,
        memoryDifficulty: null,
        references: [],
        createTime: 0,
        updateTime: 0,
      };
      expect(judgeAnswer(card, answer)).toBe(expected);
      if (type === "cloze") expect(judgeAnswer(card, { cloze: {} })).toBe(false);
    }
  });
});

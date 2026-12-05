import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandContext } from "@tau/rpc";
import type { ImportQuizFlashcardsInput } from "@/types/flashcard";

vi.mock("electron");
vi.mock("../video-note-index-queue");

import MAIN_SCHEMA_SQL from "../../../../../../packages/db-schema/schema/main.sql?raw";
import FlashcardTable from "../tables/flashcard";

let db: Database.Database;
const ctx: CommandContext = { broadcastAll: vi.fn(), broadcastOthers: vi.fn() };
const card = (id: number): ImportQuizFlashcardsInput["cards"][number] => ({
  type: "qa",
  prompt: [{ type: "paragraph", children: [{ type: "formatted", text: `Question ${id}` }] }],
  data: { sourceQuizItemId: id, answer: `Answer ${id}` },
});

beforeEach(() => {
  db = new Database(":memory:");
  db.exec(MAIN_SCHEMA_SQL);
  vi.clearAllMocks();
});
afterEach(() => db.close());

it("并发请求共用默认牌组，同牌组源题只导入一次且允许导入其他牌组", async () => {
  const input: ImportQuizFlashcardsInput = {
    targetDeck: { kind: "create", name: "Notebook" },
    cards: [card(101), card(101), card(102)],
  };
  const results = await Promise.all(
    [input, { ...input, targetDeck: { kind: "create" as const, name: " notebook " } }].map(
      payload => Promise.resolve().then(() => FlashcardTable.importQuizFlashcards(db, payload, ctx))
    )
  );
  expect(results[0].deck.id).toBe(results[1].deck.id);
  expect(results.flatMap(result => result.importedIds).sort()).toEqual([101, 102]);
  expect(
    FlashcardTable.listFlashcards(db, { deckId: results[0].deck.id })
      .map(c => c.data.sourceQuizItemId)
      .sort()
  ).toEqual([101, 102]);

  const other = FlashcardTable.importQuizFlashcards(
    db,
    {
      targetDeck: { kind: "create", name: "Other" },
      cards: [card(101)],
    },
    ctx
  );
  expect(other.deck.id).not.toBe(results[0].deck.id);
  expect(other.importedIds).toEqual([101]);
});

it("任意卡片写入失败会回滚整批卡片和新牌组，提交前不发送变更通知", () => {
  db.exec(`CREATE TRIGGER reject_second_quiz_card BEFORE INSERT ON flashcards
    WHEN json_extract(NEW.data, '$.sourceQuizItemId') = 102
    BEGIN SELECT RAISE(ABORT, 'quiz import failed'); END;`);
  const input: ImportQuizFlashcardsInput = {
    targetDeck: { kind: "create", name: "Notebook" },
    cards: [card(101), card(102)],
  };
  expect(() => FlashcardTable.importQuizFlashcards(db, input, ctx)).toThrow("quiz import failed");
  expect(FlashcardTable.listDecks(db)).toEqual([]);
  expect(FlashcardTable.listFlashcards(db)).toEqual([]);
  expect(ctx.broadcastAll).not.toHaveBeenCalled();
  expect(ctx.broadcastOthers).not.toHaveBeenCalled();

  db.exec("DROP TRIGGER reject_second_quiz_card");
  expect(FlashcardTable.importQuizFlashcards(db, input, ctx).importedIds).toEqual([101, 102]);
  expect(ctx.broadcastAll).toHaveBeenCalledTimes(1);
});

it("已有牌组导入失败保留原卡片，失效牌组不会被悄悄新建替代", () => {
  const deck = FlashcardTable.createDeck(db, { name: "Notebook" });
  const existing = FlashcardTable.createFlashcard(db, { ...card(101), deckId: deck.id });
  const input: ImportQuizFlashcardsInput = {
    targetDeck: { kind: "existing", deckId: deck.id },
    cards: [card(102), card(0)],
  };
  expect(() => FlashcardTable.importQuizFlashcards(db, input, ctx)).toThrow("测验题来源 ID 无效");
  expect(FlashcardTable.listFlashcards(db, { deckId: deck.id }).map(c => c.id)).toEqual([
    existing.id,
  ]);
  expect(() =>
    FlashcardTable.importQuizFlashcards(
      db,
      {
        ...input,
        targetDeck: { kind: "existing", deckId: deck.id + 100 },
      },
      ctx
    )
  ).toThrow("目标牌组不存在");
  expect(FlashcardTable.listDecks(db).map(d => d.id)).toEqual([deck.id]);
});

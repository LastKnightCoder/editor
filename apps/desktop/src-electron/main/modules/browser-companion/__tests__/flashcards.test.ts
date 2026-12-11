// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";

const state = vi.hoisted(() => ({ current: null as Database.Database | null, connectionId: "a" }));
vi.mock("electron");
vi.mock("../../video-note-index-queue");
vi.mock("../../database", () => ({
  default: {
    getCurrentDatabase: () => state.current,
    commandConnection: () => ({ connectionId: state.connectionId }),
  },
}));
vi.mock("../../database-notifications", () => ({ broadcastDatabaseChange: vi.fn() }));

import FlashcardTable from "../../tables/flashcard";
import { createCompanionFlashcard, listCompanionFlashcardDecks } from "../flashcards";

let first: Database.Database;
let second: Database.Database;
beforeEach(() => {
  first = new Database(":memory:");
  second = new Database(":memory:");
  for (const db of [first, second]) db.exec(schema);
  FlashcardTable.createDeck(first, { name: "A 的卡组" });
  FlashcardTable.createDeck(second, { name: "B 的卡组" });
  state.current = first;
  state.connectionId = "a";
});
afterEach(() => {
  state.current = null;
  first.close();
  second.close();
});
const request = () => ({
  connectionId: listCompanionFlashcardDecks().connectionId,
  deckId: listCompanionFlashcardDecks().decks[0].id,
  text: "TLB",
  contextText: "TLB 是快表",
  url: "https://example.com",
  title: "来源",
});

it.each(["切库", "重连"])("选择卡组后%s，旧连接请求不写入任何卡片", action => {
  const input = request();
  if (action === "切库") state.current = second;
  state.connectionId = "new-connection";
  expect(() => createCompanionFlashcard(input)).toThrow("资料库已切换");
  for (const db of [first, second])
    expect(db.prepare("SELECT COUNT(*) AS n FROM flashcards").get()).toEqual({ n: 0 });
  const created = createCompanionFlashcard(request());
  expect(created.deckName).toBe(action === "切库" ? "B 的卡组" : "A 的卡组");
});

it("指定卡组删除后拒绝创建，不另建默认卡组", () => {
  const input = request();
  FlashcardTable.deleteDeck(first, input.deckId);
  expect(() => createCompanionFlashcard(input)).toThrow("卡组不存在");
  expect(FlashcardTable.listDecks(first)).toEqual([]);
});

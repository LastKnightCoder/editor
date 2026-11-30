import { describe, expect, it } from "vitest";
import {
  PAGE_CHAT_ENTRY,
  backTo,
  nextDormancyAt,
  pushEntries,
  selectDormant,
  type AssistEntry,
} from "../assistStack";

let key = 0;
const options = { stackable: (view: string) => view === "card", nextKey: () => ++key };
const views = (stack: readonly AssistEntry[]) => stack.map(entry => entry.view);
const push = (stack: readonly AssistEntry[], view: string, params?: unknown) =>
  pushEntries(stack, [{ view, params }], options);

describe("右栏历史栈", () => {
  it("对话 → 卡片 → 网页逐层返回，中间层不丢", () => {
    const stack = push(push(push([], "chat"), "card", { id: 1 }), "web", { url: "a" });
    expect(views(stack)).toEqual(["chat", "card", "web"]);
    const card = backTo(stack, stack[1].key);
    expect(views(card)).toEqual(["chat", "card"]);
    expect(card[1].params).toEqual({ id: 1 });
    expect(views(backTo(card, card[0].key))).toEqual(["chat"]);
  });

  it("可叠放的视图叠多层；不可叠放的原地换参数并保留身份", () => {
    const cards = push(push([], "card", { id: 1 }), "card", { id: 2 });
    expect(cards.map(entry => entry.params)).toEqual([{ id: 1 }, { id: 2 }]);

    const web = push([], "web", { url: "a" });
    const replaced = push(web, "web", { url: "b" });
    expect(replaced).toHaveLength(1);
    expect(replaced[0]).toMatchObject({ key: web[0].key, params: { url: "b" }, revision: 1 });
  });

  it("返回到页面对话占位时整栏让出，位置交还页面", () => {
    const stack = pushEntries(
      [],
      [{ view: PAGE_CHAT_ENTRY }, { view: "card" }, { view: "web" }],
      options
    );
    expect(views(backTo(stack, stack[1].key))).toEqual([PAGE_CHAT_ENTRY, "card"]);
    expect(backTo(stack, stack[0].key)).toEqual([]);
  });

  it("栈顶不会停在页面对话占位上", () => {
    expect(pushEntries([], [{ view: PAGE_CHAT_ENTRY }], options)).toEqual([]);
  });
});

describe("被盖住的网页按需收回", () => {
  const limit = { live: 2, idleMs: 1000 };
  const limitOf = (view: string) => (view === "web" ? limit : undefined);
  // 相邻的网页会原地替换，栈里的多个网页总隔着别的视图
  const stackOf = (...names: string[]) =>
    names.reduce<readonly AssistEntry[]>((stack, name) => push(stack, name), []);

  it("超出保留数时先收回盖得最久的，栈顶与其他视图不受影响", () => {
    const stack = stackOf("web", "card", "web", "card", "web", "card", "web");
    const since = new Map(stack.map((entry, index) => [entry.key, index * 10]));
    const dormant = selectDormant(stack, since, new Set(), 70, limitOf);
    expect(dormant).toEqual([stack[0].key]);
  });

  it("被盖住超时即收回，已收回的不重复计入", () => {
    const stack = stackOf("web", "card", "web", "card");
    const since = new Map([
      [stack[0].key, 0],
      [stack[1].key, 0],
      [stack[2].key, 600],
    ]);
    expect(selectDormant(stack, since, new Set(), 999, limitOf)).toEqual([]);
    expect(nextDormancyAt(stack, since, new Set(), limitOf)).toBe(1000);
    expect(selectDormant(stack, since, new Set(), 1000, limitOf)).toEqual([stack[0].key]);
    expect(nextDormancyAt(stack, since, new Set([stack[0].key]), limitOf)).toBe(1600);
  });
});

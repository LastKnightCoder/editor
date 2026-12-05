import { expect, it } from "vitest";
import zhCN from "../locales/zh-CN.json";
import zhTW from "../locales/zh-TW.json";
import enUS from "../locales/en-US.json";

it("引用、测验挂起与保存笔记的三语键和插值契约对齐", () => {
  const prefixes = [
    "quiz.quote",
    "quiz.review",
    "quiz.suspended",
    "chat.save",
    "quiz.source",
    "quiz.locateSource",
    "quiz.askAi",
    "quiz.unanswered",
    "quiz.resume",
    "quiz.dismissSuspended",
  ];
  const focused = (messages: Record<string, string>) =>
    Object.keys(messages)
      .filter(key => prefixes.some(prefix => key.startsWith(prefix)))
      .sort();
  const keys = focused(zhCN);
  expect(keys.length).toBeGreaterThan(0);
  const placeholders = (value: string) =>
    [...value.matchAll(/\{\{([^}]+)\}\}/g)].map(match => match[1]).sort();
  for (const messages of [zhTW, enUS]) {
    expect(focused(messages)).toEqual(keys);
    const dictionary: Record<string, string> = messages;
    const source: Record<string, string> = zhCN;
    for (const key of keys)
      expect(placeholders(dictionary[key])).toEqual(placeholders(source[key]));
  }
});

import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "../quickAdd";

/** 固定「现在」：2026-09-24 周四 14:20（本地时区） */
const NOW = new Date(2026, 8, 24, 14, 20).getTime();
const at = (m: number, d: number, h = 0, mi = 0) => new Date(2026, m - 1, d, h, mi).getTime();
const groups = [
  { id: 1, title: "编辑器重构" },
  { id: 2, title: "生活" },
];
const parse = (text: string) => parseQuickAdd(text, { now: NOW, groups });

describe("parseQuickAdd", () => {
  it("日期 + 时刻 + #项目 → 截止任务", () => {
    expect(parse("明天 17:00 交周报 #编辑器")).toEqual({
      title: "交周报",
      type: "deadline",
      dueAt: at(9, 25, 17),
      startAt: null,
      recurrence: null,
      groupId: 1,
      schedule: null,
      priority: "none",
      tags: [],
    });
  });

  it("识别优先级与 @标签，保留邮箱与普通词中的符号", () => {
    expect(parse("明天 15:00 评审设计稿 !高 @评审 @设计 @评审 #编辑器")).toEqual({
      title: "评审设计稿",
      type: "deadline",
      dueAt: at(9, 25, 15),
      startAt: null,
      recurrence: null,
      groupId: 1,
      schedule: null,
      priority: "high",
      tags: ["评审", "设计"],
    });
    expect(parse("整理文档 p2 @规范")).toMatchObject({
      title: "整理文档",
      priority: "medium",
      tags: ["规范"],
    });
    expect(parse("给 dev@example.com 发 step2 说明")).toMatchObject({
      title: "给 dev@example.com 发 step2 说明",
      priority: "none",
      tags: [],
    });
  });

  it("只写日期 = 全天截止（时间部分为 0）", () => {
    expect(parse("下周三 交报告")).toMatchObject({
      type: "deadline",
      dueAt: at(9, 30),
      title: "交报告",
    });
    expect(parse("10月3日 挑书单")).toMatchObject({ dueAt: at(10, 3), title: "挑书单" });
    expect(parse("周六 洗车")).toMatchObject({ dueAt: at(9, 26) });
  });

  it("时段 → 普通任务 + 安排进该时段；跨零点截到当天", () => {
    expect(parse("周六 10:00-12:00 读书")).toMatchObject({
      type: "normal",
      dueAt: null,
      schedule: { startDate: at(9, 26), startTime: 600, endTime: 720 },
      title: "读书",
    });
    expect(parse("今天 23:00-01:00 熬夜")).toMatchObject({
      schedule: { startDate: at(9, 24), startTime: 1380, endTime: 1439 },
    });
  });

  it("周期词 → 周期任务（时刻不入库）", () => {
    expect(parse("每周一、四 周会")).toMatchObject({
      type: "recurring",
      recurrence: { type: "weekly", weekdays: [1, 4] },
      title: "周会",
    });
    expect(parse("每天 22:00 拉伸")).toMatchObject({
      type: "recurring",
      recurrence: { type: "daily" },
      title: "拉伸",
    });
    expect(parse("每月25号 交房租 #生活")).toMatchObject({
      recurrence: { type: "monthly", monthDay: 25 },
      groupId: 2,
      title: "交房租",
    });
  });

  it("口语时刻：晚上 8 点、已过去的时刻顺延到明天", () => {
    expect(parse("晚上8点 吃饭")).toMatchObject({ dueAt: at(9, 24, 20), title: "吃饭" });
    expect(parse("9:00 晨会")).toMatchObject({ dueAt: at(9, 25, 9), title: "晨会" });
  });

  it("与日程同一套日期词表：周末 / 大后天 / 几号 / 中文时刻 / 隐含时段", () => {
    expect(parse("周末 洗车")).toMatchObject({ type: "deadline", dueAt: at(9, 26), title: "洗车" });
    expect(parse("下周末 露营")).toMatchObject({ dueAt: at(10, 3) });
    expect(parse("大后天 还书")).toMatchObject({ dueAt: at(9, 27) });
    expect(parse("28号 交房租")).toMatchObject({ dueAt: at(9, 28), title: "交房租" });
    expect(parse("明早九点半 晨跑")).toMatchObject({ dueAt: at(9, 25, 9, 30), title: "晨跑" });
    expect(parse("明天下午3点到5点 写周报")).toMatchObject({
      type: "normal",
      schedule: { startDate: at(9, 25), startTime: 900, endTime: 1020 },
      title: "写周报",
    });
  });

  it("未识别的内容原样作标题", () => {
    expect(parse("买猫粮")).toMatchObject({ type: "normal", title: "买猫粮", groupId: null });
    expect(parse("#不存在 整理桌面")).toMatchObject({ title: "#不存在 整理桌面", groupId: null });
  });

  it("支持英文日期、12h 时段与周期表达", () => {
    expect(parse("tomorrow 3pm Submit deck p1 @review #编辑器")).toMatchObject({
      title: "Submit deck",
      type: "deadline",
      dueAt: at(9, 25, 15),
      priority: "high",
      tags: ["review"],
      groupId: 1,
    });
    expect(parse("today 2-4:30pm Deep work")).toMatchObject({
      title: "Deep work",
      type: "normal",
      schedule: { startDate: at(9, 24), startTime: 14 * 60, endTime: 16 * 60 + 30 },
    });
    expect(parse("every mon, wed Standup")).toMatchObject({
      title: "Standup",
      type: "recurring",
      recurrence: { type: "weekly", weekdays: [1, 3] },
    });
    expect(parse("monthly 15 Pay rent")).toMatchObject({
      title: "Pay rent",
      type: "recurring",
      recurrence: { type: "monthly", monthDay: 15 },
    });
  });
});

it.each([
  "联系 fri@example.com",
  "联系 daily@example.com",
  "打开 https://example.com/tomorrow#工作",
  "打开 https://example.com/3pm",
])("保留链接与邮箱中的自然语言片段：%s", input => {
  expect(parse(input)).toMatchObject({
    title: input,
    recurrence: null,
    type: "normal",
    groupId: null,
    dueAt: null,
    schedule: null,
  });
});

it("保留紧贴标题的项目标签兼容，链接锚点不会抢占项目匹配", () => {
  expect(parse("任务#编辑器")).toMatchObject({ title: "任务", groupId: 1 });
  expect(parse("https://example.com/#编辑器 任务#编辑器")).toMatchObject({
    title: "https://example.com/#编辑器 任务",
    groupId: 1,
  });
});

it("链接与外部周期词相同时按命中位置摘除外部片段", () => {
  expect(parse("打开 https://example.com/daily daily 检查")).toMatchObject({
    title: "打开 https://example.com/daily 检查",
    type: "recurring",
    recurrence: { type: "daily" },
  });
});

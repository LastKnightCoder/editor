import { describe, expect, it } from "vitest";
import { parseQuickAdd, parseScheduleQuickAdd } from "./quickAdd.ts";

describe("示意快速添加解析", () => {
  it("日期 + 时刻 + 项目识别为截止任务", () => {
    expect(parseQuickAdd("明天 17:00 交周报 #工作")).toMatchObject({
      title: "交周报",
      kind: "deadline",
      bucket: "tomorrow",
      main: "17:00",
      project: "工作",
    });
  });

  it("下午几点换算成 24 小时", () => {
    expect(parseQuickAdd("今天下午3点 评审")?.main).toBe("15:00");
  });

  it("每周几识别为周期任务", () => {
    expect(parseQuickAdd("每周一、四 周会")).toMatchObject({
      title: "周会",
      kind: "recurring",
      sub: "打卡",
    });
  });

  it("支持识别优先级与多个标签", () => {
    expect(parseQuickAdd("明天 17:00 交周报 !高 @评审 @复盘 #工作")).toMatchObject({
      title: "交周报",
      kind: "deadline",
      bucket: "tomorrow",
      main: "17:00",
      project: "工作",
      priority: "high",
      tags: ["评审", "复盘"],
    });
    expect(parseQuickAdd("准备提纲 p2 @写作")).toMatchObject({
      title: "准备提纲",
      kind: "normal",
      priority: "medium",
      tags: ["写作"],
    });
  });

  it("没有时间就是普通任务，空输入不解析", () => {
    expect(parseQuickAdd("买牛奶")).toMatchObject({
      kind: "normal",
      bucket: "none",
    });
    expect(parseQuickAdd("   ")).toBeNull();
  });
});

describe("示意日程快速添加解析", () => {
  // 2026-10-26 是周一
  const options = { calendars: ["工作", "生活", "学习"], todayWeekday: 0 };

  it("文档示例句：明天下午 3 点、日历与地点都从标题摘除", () => {
    expect(parseScheduleQuickAdd("明天 3 点 评审 @市图书馆 #工作", options)).toEqual({
      title: "评审",
      dayOffset: 1,
      start: "15:00",
      end: "16:00",
      calendar: "工作",
      location: "市图书馆",
    });
  });

  it("地点到下一个空格结束，邮箱里的 @ 不算地点", () => {
    expect(parseScheduleQuickAdd("@3号楼 B201 碰头", options)).toMatchObject({
      title: "B201 碰头",
      location: "3号楼",
    });
    expect(parseScheduleQuickAdd("回复 a@b.com", options)).toMatchObject({
      title: "回复 a@b.com",
      location: undefined,
    });
  });

  it("匹配不到的 #日历 留在标题里，前缀可以命中", () => {
    expect(parseScheduleQuickAdd("复盘 #旅行", options)).toMatchObject({
      title: "复盘 #旅行",
      calendar: undefined,
    });
    expect(parseScheduleQuickAdd("背单词 #学", options)?.calendar).toBe("学习");
  });

  it("没写日期与时间是选中日的全天日程，周几按本周往后算", () => {
    expect(parseScheduleQuickAdd("写作日", options)).toMatchObject({
      dayOffset: undefined,
      start: undefined,
    });
    expect(parseScheduleQuickAdd("周五 10:00-11:30 牙医", options)).toMatchObject({
      title: "牙医",
      dayOffset: 4,
      start: "10:00",
      end: "11:30",
    });
  });
});

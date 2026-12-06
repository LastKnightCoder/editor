import { describe, expect, it } from "vitest";
import { parseQuickAdd } from "../quickAdd";

// 2026-09-24 周四 10:42
const NOW = new Date(2026, 8, 24, 10, 42);
const day = (m: number, d: number, y = 2026) => new Date(y, m - 1, d).getTime();
const calendars = [
  { id: 1, title: "工作" },
  { id: 2, title: "学习成长" },
];
const parse = (input: string, baseDate = day(9, 24)) =>
  parseQuickAdd(input, { baseDate, now: NOW, calendars });

describe("parseQuickAdd", () => {
  it("地点里的日期和链接片段不参与时间与日历解析，邮箱保持原样", () => {
    expect(parse("明天 15:00 评审 @https://meet.example.com/10:00#工作 #学习")).toMatchObject({
      title: "评审",
      date: day(9, 25),
      startTime: 900,
      calendarId: 2,
      location: "https://meet.example.com/10:00#工作",
    });
    expect(parse("评审 @明天3点会议室")).toMatchObject({
      title: "评审",
      date: day(9, 24),
      startTime: null,
      location: "明天3点会议室",
    });
    expect(parse("联系 user@example.com ＠会议室 #工作")).toMatchObject({
      title: "联系 user@example.com",
      location: "会议室",
      calendarId: 1,
    });
  });

  it("相对日期 + 时间范围 + 日历", () => {
    const r = parse("明天 15:00-16:30 评审日历方案 #工作");
    expect(r).toMatchObject({
      title: "评审日历方案",
      date: day(9, 25),
      startTime: 15 * 60,
      endTime: 16 * 60 + 30,
      calendarId: 1,
    });
    expect(r.hints).toEqual({ date: "明天", time: "15:00-16:30", calendar: "工作" });
  });

  it("中文时刻与时段", () => {
    expect(parse("下午3点半 组会")).toMatchObject({
      title: "组会",
      startTime: 15 * 60 + 30,
      endTime: 16 * 60 + 30,
    });
    expect(parse("明早9点 晨跑")).toMatchObject({ date: day(9, 25), startTime: 9 * 60 });
    expect(parse("今晚八点 读书会")).toMatchObject({ date: day(9, 24), startTime: 20 * 60 });
    expect(parse("中午12点 午饭")).toMatchObject({ startTime: 12 * 60 });
    expect(parse("3点到5点 写周报")).toMatchObject({ startTime: 15 * 60, endTime: 17 * 60 });
    expect(parse("上午10点15 站会")).toMatchObject({ startTime: 10 * 60 + 15 });
  });

  it("不带时段的 1–6 点按下午，7 点起保持原样", () => {
    expect(parse("3点 开会").startTime).toBe(15 * 60);
    expect(parse("9点 开会").startTime).toBe(9 * 60);
  });

  it("星期：本周已过的顺延到下周；下周固定下周", () => {
    expect(parse("周五 羽毛球").date).toBe(day(9, 25));
    expect(parse("周一 周会").date).toBe(day(9, 28));
    expect(parse("下周三 评审").date).toBe(day(9, 30));
    expect(parse("星期日 聚餐").date).toBe(day(9, 27));
  });

  it("周末：本周六（周末当天取今天）、下周末、下下周末", () => {
    expect(parse("周末 爬山")).toMatchObject({ title: "爬山", date: day(9, 26), startTime: null });
    expect(parse("这周末下午3点 看电影").hints).toEqual({ date: "这周末", time: "下午3点" });
    expect(parse("下周末 露营")).toMatchObject({ title: "露营", date: day(10, 3) });
    expect(parse("下下周末 搬家")).toMatchObject({ date: day(10, 10) });
    const onSat = parseQuickAdd("周末 打扫", {
      baseDate: 0,
      now: new Date(2026, 8, 26, 9),
      calendars,
    });
    const onSun = parseQuickAdd("周末 打扫", {
      baseDate: 0,
      now: new Date(2026, 8, 27, 9),
      calendars,
    });
    expect(onSat.date).toBe(day(9, 26));
    expect(onSun.date).toBe(day(9, 27));
    expect(
      parseQuickAdd("下周末 聚餐", { baseDate: 0, now: new Date(2026, 8, 27, 9), calendars }).date
    ).toBe(day(10, 3));
  });

  it("绝对日期：月日、斜杠、几号；已过的月日算明年", () => {
    expect(parse("10月1日 国庆").date).toBe(day(10, 1));
    expect(parse("9/30 体检").date).toBe(day(9, 30));
    expect(parse("28号 交房租").date).toBe(day(9, 28));
    expect(parse("3月5日 牙医").date).toBe(day(3, 5, 2027));
  });

  it("无日期用选中日，无时间为全天", () => {
    const r = parse("整理书架", day(9, 26));
    expect(r).toMatchObject({
      title: "整理书架",
      date: day(9, 26),
      startTime: null,
      endTime: null,
    });
  });

  it("日历按名前缀匹配；不存在的标签留在标题里", () => {
    expect(parse("背单词 #学习").calendarId).toBe(2);
    const r = parse("背单词 #不存在");
    expect(r.calendarId).toBeNull();
    expect(r.title).toBe("背单词 #不存在");
  });

  it("支持英文日期 / 12h 时刻范围 / 中英文重复规则，且不误伤 @地点 中的重复词", () => {
    expect(parse("tomorrow 3pm-4:30pm Design review #工作")).toMatchObject({
      title: "Design review",
      date: day(9, 25),
      startTime: 15 * 60,
      endTime: 16 * 60 + 30,
      calendarId: 1,
      recurrence: null,
    });
    expect(parse("next fri 9-11am Sprint demo")).toMatchObject({
      title: "Sprint demo",
      date: day(10, 2),
      startTime: 9 * 60,
      endTime: 11 * 60,
    });
    expect(parse("每周二 10:00 产品例会 #工作")).toMatchObject({
      title: "产品例会",
      date: day(9, 29),
      startTime: 10 * 60,
      endTime: 11 * 60,
      calendarId: 1,
      recurrence: { type: "weekly", interval: 1, weekdays: [2] },
    });
    expect(parse("every mon,wed 9am-9:30am Standup")).toMatchObject({
      title: "Standup",
      date: day(9, 28),
      startTime: 9 * 60,
      endTime: 9 * 60 + 30,
      recurrence: { type: "weekly", interval: 1, weekdays: [1, 3] },
    });
    expect(parse("评审 @每周二会议室")).toMatchObject({
      title: "评审",
      location: "每周二会议室",
      recurrence: null,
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
    calendarId: null,
    startTime: null,
  });
});

it("保留紧贴标题的日历标签兼容，链接中的锚点不参与匹配", () => {
  expect(parse("会议#工作")).toMatchObject({ title: "会议", calendarId: 1 });
  expect(parse("https://example.com/#工作 会议#学习成长")).toMatchObject({
    title: "https://example.com/#工作 会议",
    calendarId: 2,
  });
});

it("链接与外部时间词相同时只移除外部片段", () => {
  expect(parse("打开 https://example.com/tomorrow/3pm tomorrow 3pm 会议")).toMatchObject({
    title: "打开 https://example.com/tomorrow/3pm 会议",
    date: day(9, 25),
    startTime: 900,
  });
});

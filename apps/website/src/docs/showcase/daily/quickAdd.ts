/**
 * 示意用的快速添加解析：覆盖文档里举的几种说法（今天/明天/后天、周几、几点、!高/p1、@标签、#项目、每天/每周），
 * 不追求和软件完全一致，只让读者感受到「一句话就能记下」。
 * 日程的说法另见 parseScheduleQuickAdd：`@` 是地点、`#` 是日历，不带时段的 1–6 点按下午算。
 */
export type QuickKind = "normal" | "deadline" | "recurring";
export type QuickPriority = "high" | "medium" | "low";
export type Bucket = "today" | "tomorrow" | "later" | "none";

export interface QuickParsed {
  title: string;
  kind: QuickKind;
  bucket: Bucket;
  /** 时间槽主行，如 17:00、周四 */
  main?: string;
  /** 时间槽副行，如 截止、打卡 */
  sub?: string;
  /** 识别结果的说明文字 */
  label: string;
  project?: string;
  priority?: QuickPriority;
  tags?: string[];
}

const PRIORITY_MAP: Record<string, QuickPriority> = {
  高: "high",
  中: "medium",
  低: "low",
  p1: "high",
  p2: "medium",
  p3: "low",
};

const WEEKDAYS = "一二三四五六日";

const pad = (value: number) => String(value).padStart(2, "0");

function pickTime(text: string, bareAfternoon = false): { time?: string; rest: string } {
  const clock = /(\d{1,2})[:：](\d{2})/.exec(text);
  if (clock)
    return {
      time: `${clock[1].padStart(2, "0")}:${clock[2]}`,
      rest: text.replace(clock[0], ""),
    };
  const hour = /(上午|下午|晚上)?\s*(\d{1,2})\s*点(半)?/.exec(text);
  if (!hour) return { rest: text };
  let value = Number(hour[2]);
  if ((hour[1] === "下午" || hour[1] === "晚上") && value < 12) value += 12;
  else if (bareAfternoon && !hour[1] && value >= 1 && value <= 6) value += 12;
  return {
    time: `${pad(value)}:${hour[3] ? "30" : "00"}`,
    rest: text.replace(hour[0], ""),
  };
}

export function parseQuickAdd(input: string): QuickParsed | null {
  let text = input.trim();
  if (!text) return null;

  let project: string | undefined;
  text = text.replace(/#(\S+)/, (_, name: string) => {
    project = name;
    return "";
  });

  let priority: QuickPriority | undefined;
  text = text.replace(
    /(?:[!！](高|中|低)|(?:^|\s)(p[123])(?=\s|$))/i,
    (match, cn?: string, p?: string) => {
      const key = (cn ?? p ?? "").toLowerCase();
      priority = PRIORITY_MAP[key];
      return match.startsWith(" ") ? " " : "";
    }
  );

  const tags: string[] = [];
  text = text.replace(/@(\S+)/g, (_, tag: string) => {
    if (!tags.includes(tag)) tags.push(tag);
    return "";
  });
  const tagList = tags.length ? tags : undefined;

  const recurring = /每(天|周[一二三四五六日、]+|个?工作日)/.exec(text);
  if (recurring) {
    const title = text.replace(recurring[0], "").replace(/\s+/g, " ").trim();
    return {
      title,
      kind: "recurring",
      bucket: "today",
      main: recurring[1] === "天" ? "每天" : recurring[0].replace("每", ""),
      sub: "打卡",
      label: `周期 · ${recurring[0]}`,
      project,
      priority,
      tags: tagList,
    };
  }

  let bucket: Bucket = "none";
  let day: string | undefined;
  const dayWord = /(今天|明天|后天|周([一二三四五六日]))/.exec(text);
  if (dayWord) {
    text = text.replace(dayWord[0], "");
    day = dayWord[1];
    bucket = day === "今天" ? "today" : day === "明天" ? "tomorrow" : "later";
  }
  const { time, rest } = pickTime(text);
  const title = rest.replace(/\s+/g, " ").trim();
  if (!day && !time)
    return {
      title,
      kind: "normal",
      bucket: "none",
      label: "普通任务",
      project,
      priority,
      tags: tagList,
    };
  if (!day) bucket = "today";
  return {
    title,
    kind: "deadline",
    bucket,
    main: time ?? (day && WEEKDAYS.includes(day.slice(-1)) ? day : "全天"),
    sub: "截止",
    label: `截止 · ${day ?? "今天"}${time ? ` ${time}` : ""}`,
    project,
    priority,
    tags: tagList,
  };
}

export interface ScheduleParsed {
  title: string;
  /** 相对今天的天数；没写日期时为空，由调用方落到选中日 */
  dayOffset?: number;
  /** HH:MM；没写时间 = 全天 */
  start?: string;
  end?: string;
  /** 命中的日历名；`#` 后的名字匹配不到日历时原样留在标题里 */
  calendar?: string;
  location?: string;
}

const DAY_OFFSET: Record<string, number> = { 今天: 0, 明天: 1, 后天: 2 };

function addHour(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour >= 23 ? "23:59" : `${pad(hour + 1)}:${pad(minute)}`;
}

/**
 * 日程快速添加：`@地点`（须在开头或空格后，到下一个空格为止）、`#日历`（精确匹配优先，其次前缀）、
 * 日期与时间（10:00-11:30 这样的范围，或只写开始默认 1 小时）。todayWeekday 以周一为 0。
 */
export function parseScheduleQuickAdd(
  input: string,
  options: { calendars: string[]; todayWeekday: number }
): ScheduleParsed | null {
  if (!input.trim()) return null;
  let text = ` ${input} `;

  let location: string | undefined;
  text = text.replace(/(\s)[@＠](\S+)/, (_, space: string, place: string) => {
    location = place;
    return space;
  });

  let calendar: string | undefined;
  const tag = /[#＃](\S+)/.exec(text);
  if (tag) {
    const name = tag[1];
    calendar =
      options.calendars.find(item => item === name) ??
      options.calendars.find(item => item.startsWith(name));
    if (calendar) text = text.replace(tag[0], " ");
  }

  let dayOffset: number | undefined;
  const dayWord = /今天|明天|后天|周([一二三四五六日])/.exec(text);
  if (dayWord) {
    text = text.replace(dayWord[0], " ");
    dayOffset = dayWord[1]
      ? (WEEKDAYS.indexOf(dayWord[1]) - options.todayWeekday + 7) % 7
      : DAY_OFFSET[dayWord[0]];
  }

  let start: string | undefined;
  let end: string | undefined;
  const range = /(\d{1,2})[:：](\d{2})\s*[-–~到]\s*(\d{1,2})[:：](\d{2})/.exec(text);
  if (range) {
    start = `${pad(Number(range[1]))}:${range[2]}`;
    end = `${pad(Number(range[3]))}:${range[4]}`;
    text = text.replace(range[0], " ");
    if (end <= start) end = addHour(start);
  } else {
    const picked = pickTime(text, true);
    text = picked.rest;
    start = picked.time;
    if (start) end = addHour(start);
  }

  return {
    title: text.replace(/\s+/g, " ").trim(),
    dayOffset,
    start,
    end,
    calendar,
    location,
  };
}

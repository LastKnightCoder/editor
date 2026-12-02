export interface PomodoroCalendarSpan<T> {
  readonly eventId: T;
  readonly startDate: number;
  readonly endDate: number | null;
  readonly startTime: number;
  readonly endTime: number;
}

/** 时间计划整体竞争，事件地址由调用方按本机或线上引用解释。 */
export function readPomodoroCalendarPlan<T>(
  input: unknown,
  event: (value: unknown) => T
): readonly PomodoroCalendarSpan<T>[] | null {
  if (input === null) return null;
  if (!Array.isArray(input) || input.length > 4096) throw new Error("番茄钟显示计划无效");
  const seen = new Set<string>();
  let after = -Infinity;
  const integer = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value);
  return input.map(value => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("番茄钟片段无效");
    const row = value as Record<string, unknown>;
    if (
      Object.keys(row).some(
        key => !["eventId", "startDate", "endDate", "startTime", "endTime"].includes(key)
      ) ||
      !integer(row.startDate) ||
      !Number.isFinite(new Date(row.startDate).getTime()) ||
      (row.endDate !== null && (!integer(row.endDate) || row.endDate !== row.startDate)) ||
      !integer(row.startTime) ||
      !integer(row.endTime) ||
      row.startTime < 0 ||
      row.endTime > 1439 ||
      row.endTime < row.startTime ||
      row.startDate <= after
    )
      throw new Error("番茄钟片段时间或顺序无效");
    const eventId = event(row.eventId),
      key =
        typeof eventId === "bigint" || typeof eventId === "number" || typeof eventId === "string"
          ? String(eventId)
          : JSON.stringify(eventId);
    if (seen.has(key)) throw new Error("番茄钟显示计划重复引用日程");
    seen.add(key);
    after = row.startDate;
    return {
      eventId,
      startDate: row.startDate,
      endDate: row.endDate as number | null,
      startTime: row.startTime,
      endTime: row.endTime,
    };
  });
}

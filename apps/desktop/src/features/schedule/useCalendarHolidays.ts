import { useQueries } from "@tanstack/react-query";
import { isElectron } from "@/electron";
import { getCalendarHolidays } from "@/commands/calendar";

export type HolidayBadgeKind = "off" | "work";
export type HolidayBadgeMap = Record<string, HolidayBadgeKind>;

export function resolveShowHolidayBadges(
  pref: boolean | null | undefined,
  locale: string
): boolean {
  return pref ?? locale.startsWith("zh");
}

export function holidayDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 节假日空结果保持可重取，恢复连接或再次聚焦时重新请求。 */
export function useCalendarHolidays(years: number[], enabled: boolean): HolidayBadgeMap {
  const queries = useQueries({
    queries: [...new Set(years)]
      .sort((a, b) => a - b)
      .map(year => ({
        queryKey: ["calendar-holidays", year],
        queryFn: () => getCalendarHolidays(year),
        enabled: enabled && isElectron,
        staleTime: (query: { state: { data: HolidayBadgeMap | undefined } }) =>
          Object.keys(query.state.data ?? {}).length ? 30 * 86_400_000 : 0,
        retry: false,
      })),
  });
  const badges: HolidayBadgeMap = {};
  if (enabled) for (const query of queries) Object.assign(badges, query.data);
  return badges;
}

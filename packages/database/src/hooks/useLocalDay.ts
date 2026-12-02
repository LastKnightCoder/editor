import { useEffect, useState } from "react";
import { msUntilNextLocalMidnight, startOfLocalDay } from "../core/dateFilter";

/** Activity 恢复与前台唤醒时也校正日期，避免保活组件沿用挂载时的“今天”。 */
export function useLocalDay(enabled = true): number {
  const [day, setDay] = useState(() => startOfLocalDay(new Date()));
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      clearTimeout(timer);
      setDay(startOfLocalDay(new Date()));
      timer = setTimeout(update, msUntilNextLocalMidnight());
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") update();
    };
    update();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);
  return day;
}

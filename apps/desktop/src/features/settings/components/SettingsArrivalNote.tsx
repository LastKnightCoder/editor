/**
 * 从「缺少前置条件」的提示跳进设置时的落点：页头下一行淡墨小字说明来意，
 * 条件满足后转为「已就绪」并给出回到原来那件事的文字动作；同时把目标行滚进视口并短暂铺底。
 */

import { useEffect } from "react";
import { CircleCheck, CornerDownRight } from "lucide-react";
import clsx from "clsx";
import { useAppI18n } from "@/app/i18n/react";
import { settingsRowId, useSettingsStore } from "@/app/settingsStore";

const HIGHLIGHT = ["bg-hover"];
const HIGHLIGHT_MS = 1500;
const FIND_TIMEOUT_MS = 3000;

export function SettingsArrivalNote({ section }: { section: string }) {
  const { t } = useAppI18n();
  const arrival = useSettingsStore(s => (s.arrival?.section === section ? s.arrival : null));
  const focus = arrival?.focus;

  // 目标行可能随异步列表晚到：轮询直到出现或超时；首次延后一拍，让「切换分区回页顶」先执行
  useEffect(() => {
    if (!focus) return;
    let timer = 0;
    let fade = 0;
    const startedAt = Date.now();
    const find = () => {
      const row = document.getElementById(settingsRowId(focus));
      if (!row) {
        if (Date.now() - startedAt < FIND_TIMEOUT_MS) timer = window.setTimeout(find, 100);
        return;
      }
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      row.classList.add("transition-[background-color]", "duration-500", ...HIGHLIGHT);
      fade = window.setTimeout(() => row.classList.remove(...HIGHLIGHT), HIGHLIGHT_MS);
    };
    timer = window.setTimeout(find, 60);
    return () => {
      clearTimeout(timer);
      clearTimeout(fade);
      document.getElementById(settingsRowId(focus))?.classList.remove(...HIGHLIGHT);
    };
  }, [focus]);

  if (!arrival?.reason) return null;
  const ready = !arrival.pending?.length && Boolean(arrival.readyText);
  const Icon = ready ? CircleCheck : CornerDownRight;
  const leave = () => {
    const resume = ready ? arrival.resume : undefined;
    useSettingsStore.getState().closeSettings();
    resume?.();
  };
  return (
    <div
      className="text-tau-meta text-ink-2 -mt-4 mb-6 flex items-center gap-2 px-1"
      aria-live="polite"
    >
      <Icon
        size="1.1em"
        strokeWidth={1.75}
        className={clsx("flex-none", ready ? "text-ok" : "text-ink-3")}
      />
      <span className="min-w-0 flex-1">{ready ? arrival.readyText : arrival.reason}</span>
      <button
        type="button"
        className={clsx(
          "flex-none rounded-[7px] px-[7px] py-1 text-[12px] transition-colors",
          ready && arrival.resume
            ? "text-accent-text hover:bg-accent-soft font-semibold"
            : "text-ink-2 hover:bg-hover hover:text-ink-1"
        )}
        onClick={leave}
      >
        {ready && arrival.resume
          ? (arrival.resumeLabel ?? t("settings.resume"))
          : t("settings.arrivalBack")}
      </button>
    </div>
  );
}

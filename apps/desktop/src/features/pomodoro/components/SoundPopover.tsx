import { pomoText, usePomodoroI18n } from "../i18n";
/**
 * 声音面板（Popover）：上段阶段提示音（点一下选中并试听），下段背景音（8 种环境音 + 无）。
 * 两者都经主进程广播到播放页；音量拖动时本地即时跟手，松手才落到主进程，避免拖动过程连发请求。
 */

import {
  useEffect,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { Bell, Music, Volume2 } from "lucide-react";
import { Popover, cn, toast } from "@tau/ui";
import { BACKGROUND_SOUND_OPTIONS } from "@/constants/backgroundSounds";
import type { PomodoroCueSound } from "@/types/pomodoro";
import { pomodoroActions, usePomodoroTimer } from "../timerStore";

const CUE_OPTIONS: PomodoroCueSound[] = [null, "woodblock", "chime", "bell", "drop", "tap"];

export function SoundPopover({
  trigger,
  placement = "bottom-end",
}: {
  trigger: ReactElement;
  placement?: ComponentProps<typeof Popover>["placement"];
}) {
  usePomodoroI18n();

  const sound = usePomodoroTimer(s => s.sound);
  const volume = usePomodoroTimer(s => s.volume);
  const cue = usePomodoroTimer(s => s.cue);
  const saveCue = (patch: Parameters<typeof pomodoroActions.setCue>[0], preview: boolean) =>
    void pomodoroActions
      .setCue(patch, preview)
      .catch(() => toast.error(pomoText("ui.couldNotSave")));

  return (
    <Popover trigger={trigger} placement={placement} arrow={false} className="w-[320px]">
      <Popover.Header icon={<Music className="size-[15px]" strokeWidth={1.75} />}>
        {pomoText("ui.sound")}
      </Popover.Header>
      <Popover.Body>
        <SectionTitle icon={<Bell className="size-3.5" strokeWidth={1.75} />}>
          {pomoText("ui.cueSound")}
          <span className="text-ink-3 ml-auto font-normal">{pomoText("ui.cueSoundHint")}</span>
        </SectionTitle>
        <div className="grid grid-cols-3 gap-1.5">
          {CUE_OPTIONS.map(option => (
            <SoundChip
              key={option ?? "none"}
              on={option === cue.sound}
              onClick={() => saveCue({ sound: option }, option !== null)}
            >
              {pomoText(`cue.${option ?? "none"}`)}
            </SoundChip>
          ))}
        </div>
        <VolumeSlider
          label={pomoText("ui.cueVolume")}
          value={cue.volume}
          disabled={!cue.sound}
          onCommit={value => saveCue({ volume: value }, true)}
        />

        <div className="bg-line-2 -mx-4 my-3.5 h-px" />

        <SectionTitle icon={<Music className="size-3.5" strokeWidth={1.75} />}>
          {pomoText("ui.backgroundSound")}
        </SectionTitle>
        <div className="grid grid-cols-3 gap-1.5">
          {BACKGROUND_SOUND_OPTIONS.map(option => (
            <SoundChip
              key={option.value ?? "none"}
              on={option.value === sound}
              onClick={() => void pomodoroActions.setSound(option.value)}
            >
              {pomoText(`sound.${option.value ?? "none"}`)}
            </SoundChip>
          ))}
        </div>
        <VolumeSlider
          label={pomoText("ui.volume")}
          value={volume}
          disabled={!sound}
          onCommit={value => void pomodoroActions.setVolume(value)}
        />
      </Popover.Body>
    </Popover>
  );
}

function SectionTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="text-ink-2 text-tau-sm mb-2 flex items-center gap-1.5 font-medium">
      {icon}
      {children}
    </div>
  );
}

function SoundChip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick(): void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "text-tau-meta h-8 rounded-[9px] transition-[background,color,border-color] duration-150",
        on
          ? "bg-accent-soft text-accent-text font-medium"
          : "border-line-1 text-ink-2 hover:border-ink-3 hover:text-ink-1 border"
      )}
    >
      {children}
    </button>
  );
}

function VolumeSlider({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onCommit(value: number): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <label
      className={cn(
        "text-ink-2 text-tau-sm mt-3 flex items-center gap-2.5",
        disabled && "pointer-events-none opacity-45"
      )}
    >
      <Volume2 className="size-[15px] shrink-0" strokeWidth={1.75} aria-hidden />
      <input
        type="range"
        min={0}
        max={100}
        value={draft}
        aria-label={label}
        onChange={e => setDraft(Number(e.target.value))}
        onPointerUp={() => onCommit(draft)}
        onKeyUp={() => onCommit(draft)}
        style={{ "--v": `${draft}%` } as CSSProperties}
        className={cn(
          "h-1 flex-1 cursor-pointer appearance-none rounded-full",
          "bg-[linear-gradient(to_right,var(--tau-accent)_0_var(--v),var(--tau-bg-track)_var(--v)_100%)]",
          // 圆钮：accent 实心 + 一圈 surface 描边——明暗主题下都与弹层底色拉开（surface 实心在深色下会隐没）
          "[&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none",
          "[&::-webkit-slider-thumb]:shadow-lift [&::-webkit-slider-thumb]:ring-surface [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:ring-2"
        )}
      />
      <span className="w-9 text-right tabular-nums">{draft}%</span>
    </label>
  );
}

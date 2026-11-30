export type PomodoroMode = "countdown" | "countup";

export type BackgroundSoundType =
  | null
  | "brook"
  | "birds"
  | "autumn"
  | "tide"
  | "summer"
  | "wind-chime"
  | "bonfire"
  | "rain";

export interface PomodoroPreset {
  id: number;
  name: string;
  mode: PomodoroMode;
  durationMin: number;
  /** 循环轮数；1 = 单次番茄。正计时恒为 1 */
  rounds: number;
  /** 每轮专注后的休息分钟 */
  breakMin: number;
  /** 最后一轮专注后的长休息分钟；0 = 直接结束 */
  longBreakMin: number;
  /** 阶段到点自动开始下一阶段；false 时停住等确认 */
  autoAdvance: boolean;
  sortOrder: number;
  archived: boolean;
  createTime: number;
  updateTime: number;
}

/** 预设里与循环相关的可编辑字段 */
export type PomodoroCycleSettings = Pick<
  PomodoroPreset,
  "rounds" | "breakMin" | "longBreakMin" | "autoAdvance"
>;

export type PomodoroPhase = "focus" | "break" | "long-break";

/** 循环预设运行中的阶段；单次番茄没有这一项 */
export interface PomodoroCycleState {
  /** 组 id：整组开始时刻，同组记录共享 */
  cycleId: number;
  rounds: number;
  /** 当前第几轮，从 1 开始 */
  round: number;
  phase: PomodoroPhase;
  /** 到点后停住等确认：确认后进入 next */
  waiting?: { next: PomodoroPhase };
}

/** 阶段提示音 */
export type PomodoroCueSound = null | "woodblock" | "chime" | "bell" | "drop" | "tap";

export interface PomodoroCueSettings {
  sound: PomodoroCueSound;
  volume: number;
}

export type PomodoroStatus = "running" | "paused" | "completed" | "stopped" | "aborted";

export interface PauseSpan {
  start: number;
  end?: number;
}

export interface PomodoroSession {
  id: number;
  presetId: number;
  startTime: number;
  endTime?: number;
  expectedMs?: number;
  focusMs: number;
  pauseTotalMs: number;
  pauseCount: number;
  pauses: PauseSpan[];
  status: PomodoroStatus;
  createTime: number;
  updateTime: number;
  /** 绑定的日历事件（可能已被删除，读取时须容忍悬空） */
  boundEventId?: number;
  /** 绑定的待办；绑定待办来源事件时由主进程反查填入 */
  boundTodoId?: number;
  /** 绑定对象标题快照：日历标题与展示的兜底 */
  boundTitle?: string;
  /** 落库记录：所属循环组与轮次；单次番茄为空 */
  cycleId?: number;
  cycleRound?: number;
  /** 活动会话：循环阶段（不落库） */
  cycle?: PomodoroCycleState;
}

/** 番茄的绑定对象：一条日历事件或一条待办 */
export type PomodoroBindTarget =
  | { kind: "event"; eventId: number }
  | { kind: "todo"; todoId: number };

/** 按待办聚合的专注 */
export interface PomodoroFocusSummary {
  count: number;
  focusMs: number;
}

/** 番茄自身生成的日历事件 → 所属会话的绑定 */
export interface PomodoroEventBinding {
  sessionId: number;
  boundEventId: number | null;
  boundTodoId: number | null;
}

export interface PomodoroAudioState {
  status: PomodoroStatus | null;
  sound: BackgroundSoundType;
  volume: number;
}

/** 一次提示音：seq 自增，播放端据此判断是否是新的一次 */
export interface PomodoroCuePlayback {
  seq: number;
  sound: Exclude<PomodoroCueSound, null>;
  volume: number;
  times: number;
}

export interface PomodoroAudioPlayback extends PomodoroAudioState {
  positionMs: number;
  /** 最近一次提示音；播放端只响 seq 比上次大的 */
  cue: PomodoroCuePlayback | null;
}

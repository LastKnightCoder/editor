import { invoke } from "@/electron";
import type {
  PomodoroBindTarget,
  PomodoroEventBinding,
  PomodoroFocusSummary,
  PomodoroPreset,
  PomodoroSession,
} from "@/types";
import { useBackendWebsocketStore } from "@/stores/useBackendWebsocketStore";
import type {
  BackgroundSoundType,
  PomodoroCueSettings,
  PomodoroCycleSettings,
} from "@/types/pomodoro";
import type { PomodoroNoteRequest, PomodoroNotePage } from "@tau/db-schema/pomodoro";
export function listPomodoroNotes(params: PomodoroNoteRequest): Promise<PomodoroNotePage> {
  return invoke("pomodoro:list-notes", params);
}

export const listPomodoroPresets = async (): Promise<PomodoroPreset[]> => {
  return invoke("pomodoro:list-presets");
};

export const createPomodoroPreset = async (
  payload: {
    name: string;
    mode: "countdown" | "countup";
    durationMin?: number;
  } & Partial<PomodoroCycleSettings>
): Promise<PomodoroPreset> => {
  return invoke("pomodoro:create-preset", payload);
};

export const updatePomodoroPreset = async (
  payload: {
    id: number;
    name?: string;
    mode?: "countdown" | "countup";
    durationMin?: number;
  } & Partial<PomodoroCycleSettings>
): Promise<PomodoroPreset> => {
  return invoke("pomodoro:update-preset", payload);
};

export const archivePomodoroPreset = async (id: number, archived: boolean): Promise<number> => {
  return invoke("pomodoro:archive-preset", { id, archived });
};

export const reorderPomodoroPresets = async (orderedIds: number[]): Promise<number> => {
  return invoke("pomodoro:reorder-presets", { orderedIds });
};

export const deletePomodoroPreset = async (id: number): Promise<number> => {
  return invoke("pomodoro:delete-preset", id);
};

export const getActivePomodoroSession = async (): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:get-active-session", null)) as PomodoroSession | null;
};

/** 开始专注；倒计时预设缺 expectedMs 时由主进程按预设时长补算 */
export const startPomodoroSession = async (options: {
  presetId: number;
  expectedMs?: number;
  target?: PomodoroBindTarget | null;
}): Promise<PomodoroSession> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:start-session", options)) as PomodoroSession;
};

/** 修改 / 清除进行中会话的绑定 */
export const updatePomodoroBinding = async (
  target: PomodoroBindTarget | null
): Promise<PomodoroSession> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:update-binding", { target })) as PomodoroSession;
};

export const pausePomodoroSession = async (): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:pause-session", null)) as PomodoroSession | null;
};

export const resumePomodoroSession = async (): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:resume-session", null)) as PomodoroSession | null;
};

export const stopPomodoroSession = async (asComplete = true): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:stop-session", {
    asComplete,
  })) as PomodoroSession | null;
};

export const listPomodoroSessions = async (params: {
  presetId?: number;
  start?: number;
  end?: number;
  limit?: number;
  offset?: number;
  status?: PomodoroSession["status"];
}): Promise<PomodoroSession[]> => {
  return invoke("pomodoro:list-sessions", params);
};

export const summaryPomodoroToday = async (): Promise<{
  count: number;
  focusMs: number;
}> => {
  return invoke("pomodoro:summary-today");
};

export const summaryPomodoroTotal = async (): Promise<{
  count: number;
  focusMs: number;
}> => {
  return invoke("pomodoro:summary-total");
};

export const deletePomodoroSession = async (sessionId: number): Promise<number> => {
  return invoke("pomodoro:delete-session", sessionId);
};

export const updatePomodoroSession = async (
  sessionId: number,
  focusMs: number
): Promise<PomodoroSession> => {
  return invoke("pomodoro:update-session", { sessionId, focusMs });
};

export const summaryPomodoroByTodo = async (todoId: number): Promise<PomodoroFocusSummary> => {
  return invoke("pomodoro:summary-by-todo", todoId);
};

export const getPomodoroEventBindings = async (
  calendarEventIds: number[]
): Promise<Record<number, PomodoroEventBinding>> => {
  return invoke("pomodoro:get-event-bindings", { calendarEventIds });
};

/** 循环休息中（或到点等确认时）跳过休息，直接开始下一轮专注；长休息跳过即结束整组 */
export const skipPomodoroBreak = async (): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:skip-break", null)) as PomodoroSession | null;
};

/** 「等我确认」停住时开始下一阶段 */
export const advancePomodoroPhase = async (): Promise<PomodoroSession | null> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:advance", null)) as PomodoroSession | null;
};

export const getPomodoroCue = async (): Promise<PomodoroCueSettings> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:get-cue", null)) as PomodoroCueSettings;
};

/** 改提示音设置；preview 为 true 时立即试听一次 */
export const setPomodoroCue = async (
  params: Partial<PomodoroCueSettings> & { preview?: boolean }
): Promise<PomodoroCueSettings> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) throw new Error("Client not initialized");
  return (await client.sendRequest("pomodoro:set-cue", params)) as PomodoroCueSettings;
};

export const getBackgroundSound = async (): Promise<{
  backgroundSound: BackgroundSoundType;
  backgroundVolume: number;
}> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) {
    throw new Error("Client not initialized");
  }

  const result = await client.sendRequest("pomodoro:get-background-sound", null);
  return result as {
    backgroundSound: BackgroundSoundType;
    backgroundVolume: number;
  };
};

export const setBackgroundSound = async (params: {
  backgroundSound?: BackgroundSoundType;
  backgroundVolume?: number;
}): Promise<{
  backgroundSound: BackgroundSoundType;
  backgroundVolume: number;
}> => {
  const client = useBackendWebsocketStore.getState().client;
  if (!client) {
    throw new Error("Client not initialized");
  }

  const result = await client.sendRequest("pomodoro:set-background-sound", params);
  return result as {
    backgroundSound: BackgroundSoundType;
    backgroundVolume: number;
  };
};

import {
  advancePomodoroPhase,
  archivePomodoroPreset,
  createPomodoroPreset,
  deletePomodoroPreset,
  getActivePomodoroSession,
  getBackgroundSound,
  listPomodoroPresets,
  listPomodoroSessions,
  pausePomodoroSession,
  resumePomodoroSession,
  setBackgroundSound,
  skipPomodoroBreak,
  startPomodoroSession,
  stopPomodoroSession,
  summaryPomodoroByTodo,
  summaryPomodoroToday,
  summaryPomodoroTotal,
  updatePomodoroBinding,
  updatePomodoroPreset,
} from "@/commands/pomodoro";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type {
  BackgroundSoundType,
  PomodoroBindTarget,
  PomodoroMode,
  PomodoroSession,
  ToolDefinition,
  ToolExecutionContext,
  ToolParameterSchema,
} from "@/types";
import type { MCPProviderDefinition } from "./types";

const SOUND_TYPES = [
  "brook",
  "birds",
  "autumn",
  "tide",
  "summer",
  "cafe",
  "bonfire",
  "rain",
] as const;

const SESSION_STATUSES = ["running", "paused", "completed", "stopped", "aborted"] as const;

const dbPomodoroCommands = {
  listPomodoroPresets,
  createPomodoroPreset,
  updatePomodoroPreset,
  archivePomodoroPreset,
  deletePomodoroPreset,
  listPomodoroSessions,
  summaryPomodoroToday,
  summaryPomodoroTotal,
  summaryPomodoroByTodo,
};

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const isActiveDatabase = (databaseName: string) =>
  normalizeDb(useSettingStore.getState().setting.database.active) === normalizeDb(databaseName);

const requireDatabase = (context?: ToolExecutionContext): string => {
  if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
  return context.databaseName;
};

const assertActiveDatabaseForTimer = (databaseName: string) => {
  if (!isActiveDatabase(databaseName)) {
    throw new Error("番茄计时器仅支持在当前活动资料库中控制，请先切回原资料库");
  }
};

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

const parseNonNegativeInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

const parseBindTarget = (raw: unknown): PomodoroBindTarget | null | undefined => {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("target 必须是 { kind: 'todo', todoId }、{ kind: 'event', eventId } 或 null");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind === "todo") {
    const todoId = parsePositiveInt(obj.todoId);
    if (!todoId) throw new Error("绑定待办时 todoId 必须是正整数");
    return { kind: "todo", todoId };
  }
  if (obj.kind === "event") {
    const eventId = parsePositiveInt(obj.eventId);
    if (!eventId) throw new Error("绑定日程时 eventId 必须是正整数");
    return { kind: "event", eventId };
  }
  throw new Error("target.kind 必须是 todo 或 event");
};

const invalidatePresetsIfActive = (databaseName: string) => {
  if (isActiveDatabase(databaseName)) {
    void queryClient.invalidateQueries({ queryKey: ["pomodoro", "presets"] });
  }
};

const invalidateSessionsIfActive = (databaseName: string) => {
  if (isActiveDatabase(databaseName)) {
    void queryClient.invalidateQueries({ queryKey: ["pomodoro", "sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["home"] });
  }
};

const createTools = (): ToolDefinition[] => [
  {
    name: "pomodoro_query",
    displayName: "查询番茄专注状态与统计",
    risk: "read",
    description:
      "查询番茄钟当前计时状态与背景白噪音、预设列表、今日/累计统计、历史专注记录或某条待办的累计专注时长。开始番茄前可先用 scope=presets 或 scope=status 获取可用预设 ID。",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["status", "presets", "summary", "sessions", "by_todo"],
          description:
            "查询范围：status 当前运行态+白噪音+今日摘要+活跃预设；presets 预设列表；summary 今日与总计；sessions 历史记录；by_todo 指定待办专注汇总。",
        },
        includeArchived: {
          type: "boolean",
          description: "scope=presets 时是否包含已归档预设，默认 false。",
        },
        todoId: {
          type: "integer",
          minimum: 1,
          description: "scope=by_todo 时必填，目标独立待办 ID。",
        },
        presetId: {
          type: "integer",
          minimum: 1,
          description: "scope=sessions 时可选，按预设筛选。",
        },
        start: {
          type: "integer",
          minimum: 0,
          description: "scope=sessions 时可选起始时间（Unix 毫秒）。",
        },
        end: {
          type: "integer",
          minimum: 0,
          description: "scope=sessions 时可选结束时间（Unix 毫秒）。",
        },
        status: {
          type: "string",
          enum: [...SESSION_STATUSES],
          description: "scope=sessions 时可选状态筛选。",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "scope=sessions 返回条数上限，默认 50，最大 200。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["scope"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const scope = String(args.scope ?? "");
      const commands = bindDatabaseCommands(dbPomodoroCommands, context);

      if (scope === "status") {
        const activeDb = isActiveDatabase(databaseName);
        const [presets, today, activeSession, sound] = await Promise.all([
          commands.listPomodoroPresets(),
          commands.summaryPomodoroToday(),
          activeDb ? getActivePomodoroSession().catch(() => null) : Promise.resolve(null),
          activeDb ? getBackgroundSound().catch(() => null) : Promise.resolve(null),
        ]);
        return {
          content: JSON.stringify({
            success: true,
            isActiveDatabase: activeDb,
            activeSession,
            backgroundSound: sound,
            today,
            activePresets: presets
              .filter(p => !p.archived)
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map(p => ({
                id: p.id,
                name: p.name,
                mode: p.mode,
                durationMin: p.durationMin,
                rounds: p.rounds,
                breakMin: p.breakMin,
                longBreakMin: p.longBreakMin,
                autoAdvance: p.autoAdvance,
              })),
          }),
        };
      }

      if (scope === "presets") {
        const includeArchived = args.includeArchived === true;
        const presets = await commands.listPomodoroPresets();
        return {
          content: JSON.stringify({
            success: true,
            presets: presets
              .filter(p => includeArchived || !p.archived)
              .sort((a, b) => a.sortOrder - b.sortOrder),
          }),
        };
      }

      if (scope === "summary") {
        const [today, total] = await Promise.all([
          commands.summaryPomodoroToday(),
          commands.summaryPomodoroTotal(),
        ]);
        return {
          content: JSON.stringify({ success: true, today, total }),
        };
      }

      if (scope === "by_todo") {
        const todoId = parsePositiveInt(args.todoId);
        if (!todoId) {
          return {
            content: JSON.stringify({
              success: false,
              error: "scope=by_todo 必须提供正整数 todoId",
            }),
            isParameterError: true,
          };
        }
        const summary = await commands.summaryPomodoroByTodo(todoId);
        return {
          content: JSON.stringify({ success: true, todoId, summary }),
        };
      }

      if (scope === "sessions") {
        const limit = Math.min(
          Math.max(typeof args.limit === "number" ? Math.floor(args.limit) : 50, 1),
          200
        );
        const presetId =
          args.presetId !== undefined ? (parsePositiveInt(args.presetId) ?? undefined) : undefined;
        const start =
          args.start !== undefined ? (parseNonNegativeInt(args.start) ?? undefined) : undefined;
        const end =
          args.end !== undefined ? (parseNonNegativeInt(args.end) ?? undefined) : undefined;
        const status =
          typeof args.status === "string" &&
          (SESSION_STATUSES as readonly string[]).includes(args.status)
            ? (args.status as PomodoroSession["status"])
            : undefined;
        const sessions = await commands.listPomodoroSessions({
          presetId,
          start,
          end,
          status,
          limit,
        });
        return {
          content: JSON.stringify({ success: true, count: sessions.length, sessions }),
        };
      }

      return {
        content: JSON.stringify({ success: false, error: `不支持的 scope：${scope}` }),
        isParameterError: true,
      };
    },
  },
  {
    name: "pomodoro_control",
    displayName: "控制番茄专注与管理预设",
    risk: "write",
    description:
      "控制当前资料库的番茄计时器（start/pause/resume/stop/skip_break/advance/bind/set_sound）及管理专注预设（create_preset/update_preset/archive_preset/delete_preset）。start 必须显式指定 presetId（可先用 pomodoro_query 获取预设列表）。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "start",
            "pause",
            "resume",
            "stop",
            "skip_break",
            "advance",
            "bind",
            "set_sound",
            "create_preset",
            "update_preset",
            "archive_preset",
            "delete_preset",
          ],
          description: "要执行的控制或预设管理动作。",
        },
        presetId: {
          type: "integer",
          minimum: 1,
          description: "start / update_preset / archive_preset / delete_preset 时必填的预设 ID。",
        },
        target: {
          type: ["object", "null"],
          properties: {
            kind: { type: "string", enum: ["todo", "event"] },
            todoId: { type: "integer", minimum: 1 },
            eventId: { type: "integer", minimum: 1 },
          } as Record<string, ToolParameterSchema>,
          additionalProperties: false,
          description: "start 或 bind 时绑定的待办或日程；传 null 表示清除绑定。",
        },
        asComplete: {
          type: "boolean",
          description:
            "action=stop 时是否按正常结束记账（默认 true，不足 5 分钟仍按主进程规则丢弃）。",
        },
        sound: {
          type: ["string", "null"],
          enum: [...SOUND_TYPES, null],
          description: "action=set_sound 时的背景白噪音类型，传 null 关闭背景音。",
        },
        volume: {
          type: "integer",
          minimum: 0,
          maximum: 100,
          description: "action=set_sound 时的音量（0–100）。",
        },
        name: {
          type: "string",
          minLength: 1,
          description: "create_preset / update_preset 时的预设名称。",
        },
        mode: {
          type: "string",
          enum: ["countdown", "countup"],
          description: "create_preset / update_preset 时的计时模式。",
        },
        durationMin: {
          type: "integer",
          minimum: 1,
          maximum: 360,
          description: "倒计时专注分钟数（mode=countdown 时有效）。",
        },
        rounds: {
          type: "integer",
          minimum: 1,
          maximum: 12,
          description: "循环轮数（默认 1；正计时恒为 1）。",
        },
        breakMin: {
          type: "integer",
          minimum: 0,
          maximum: 60,
          description: "短休息分钟数。",
        },
        longBreakMin: {
          type: "integer",
          minimum: 0,
          maximum: 90,
          description: "长休息分钟数（0 表示不设长休息）。",
        },
        autoAdvance: {
          type: "boolean",
          description: "阶段结束后是否自动进入下一阶段。",
        },
        archived: {
          type: "boolean",
          description: "action=archive_preset 时是否归档（true 归档，false 恢复）。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(dbPomodoroCommands, context);

      try {
        switch (action) {
          case "start": {
            assertActiveDatabaseForTimer(databaseName);
            const presetId = parsePositiveInt(args.presetId);
            if (!presetId) {
              return {
                content: JSON.stringify({
                  success: false,
                  error:
                    "start 必须提供正整数 presetId（请先用 pomodoro_query(scope='presets') 查看预设）",
                }),
                isParameterError: true,
              };
            }
            const target = parseBindTarget(args.target);
            const session = await startPomodoroSession({ presetId, target });
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "pause": {
            assertActiveDatabaseForTimer(databaseName);
            const session = await pausePomodoroSession();
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "resume": {
            assertActiveDatabaseForTimer(databaseName);
            const session = await resumePomodoroSession();
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "stop": {
            assertActiveDatabaseForTimer(databaseName);
            const asComplete = args.asComplete !== false;
            const session = await stopPomodoroSession(asComplete);
            invalidateSessionsIfActive(databaseName);
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "skip_break": {
            assertActiveDatabaseForTimer(databaseName);
            const session = await skipPomodoroBreak();
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "advance": {
            assertActiveDatabaseForTimer(databaseName);
            const session = await advancePomodoroPhase();
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "bind": {
            assertActiveDatabaseForTimer(databaseName);
            const target = parseBindTarget(args.target);
            if (target === undefined) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "bind 必须提供 target（待办/日程对象或 null 清除绑定）",
                }),
                isParameterError: true,
              };
            }
            const session = await updatePomodoroBinding(target);
            return { content: JSON.stringify({ success: true, action, session }) };
          }

          case "set_sound": {
            assertActiveDatabaseForTimer(databaseName);
            const soundArg = args.sound;
            if (
              soundArg !== undefined &&
              soundArg !== null &&
              (typeof soundArg !== "string" ||
                !(SOUND_TYPES as readonly string[]).includes(soundArg))
            ) {
              return {
                content: JSON.stringify({ success: false, error: "sound 不是受支持的白噪音类型" }),
                isParameterError: true,
              };
            }
            const volumeArg = args.volume;
            if (
              volumeArg !== undefined &&
              (typeof volumeArg !== "number" ||
                !Number.isSafeInteger(volumeArg) ||
                volumeArg < 0 ||
                volumeArg > 100)
            ) {
              return {
                content: JSON.stringify({ success: false, error: "volume 必须是 0–100 的整数" }),
                isParameterError: true,
              };
            }
            if (soundArg === undefined && volumeArg === undefined) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "set_sound 至少需要提供 sound 或 volume",
                }),
                isParameterError: true,
              };
            }
            const state = await setBackgroundSound({
              ...(soundArg !== undefined
                ? { backgroundSound: soundArg as BackgroundSoundType }
                : {}),
              ...(volumeArg !== undefined ? { backgroundVolume: volumeArg } : {}),
            });
            return { content: JSON.stringify({ success: true, action, ...state }) };
          }

          case "create_preset": {
            const name = typeof args.name === "string" ? args.name.trim() : "";
            const mode = args.mode as PomodoroMode | undefined;
            if (!name || (mode !== "countdown" && mode !== "countup")) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "create_preset 必须提供 name 与 mode（countdown 或 countup）",
                }),
                isParameterError: true,
              };
            }
            const durationMin =
              mode === "countdown" ? (parsePositiveInt(args.durationMin) ?? 25) : undefined;
            const rounds = parsePositiveInt(args.rounds);
            const breakMin = parseNonNegativeInt(args.breakMin);
            const longBreakMin = parseNonNegativeInt(args.longBreakMin);
            const created = await commands.createPomodoroPreset({
              name,
              mode,
              ...(durationMin !== undefined ? { durationMin } : {}),
              ...(rounds !== null ? { rounds } : {}),
              ...(breakMin !== null ? { breakMin } : {}),
              ...(longBreakMin !== null ? { longBreakMin } : {}),
              ...(typeof args.autoAdvance === "boolean" ? { autoAdvance: args.autoAdvance } : {}),
            });
            invalidatePresetsIfActive(databaseName);
            return { content: JSON.stringify({ success: true, action, preset: created }) };
          }

          case "update_preset": {
            const id = parsePositiveInt(args.presetId);
            if (!id) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "update_preset 必须提供正整数 presetId",
                }),
                isParameterError: true,
              };
            }
            const durationMin = parsePositiveInt(args.durationMin);
            const rounds = parsePositiveInt(args.rounds);
            const breakMin = parseNonNegativeInt(args.breakMin);
            const longBreakMin = parseNonNegativeInt(args.longBreakMin);
            const updated = await commands.updatePomodoroPreset({
              id,
              ...(typeof args.name === "string" && args.name.trim()
                ? { name: args.name.trim() }
                : {}),
              ...(args.mode === "countdown" || args.mode === "countup" ? { mode: args.mode } : {}),
              ...(durationMin !== null ? { durationMin } : {}),
              ...(rounds !== null ? { rounds } : {}),
              ...(breakMin !== null ? { breakMin } : {}),
              ...(longBreakMin !== null ? { longBreakMin } : {}),
              ...(typeof args.autoAdvance === "boolean" ? { autoAdvance: args.autoAdvance } : {}),
            });
            invalidatePresetsIfActive(databaseName);
            return { content: JSON.stringify({ success: true, action, preset: updated }) };
          }

          case "archive_preset": {
            const id = parsePositiveInt(args.presetId);
            if (!id || typeof args.archived !== "boolean") {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "archive_preset 必须提供正整数 presetId 与布尔值 archived",
                }),
                isParameterError: true,
              };
            }
            await commands.archivePomodoroPreset(id, args.archived);
            invalidatePresetsIfActive(databaseName);
            return {
              content: JSON.stringify({
                success: true,
                action,
                presetId: id,
                archived: args.archived,
              }),
            };
          }

          case "delete_preset": {
            const id = parsePositiveInt(args.presetId);
            if (!id) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "delete_preset 必须提供正整数 presetId",
                }),
                isParameterError: true,
              };
            }
            const deleted = await commands.deletePomodoroPreset(id);
            if (!deleted) {
              return {
                content: JSON.stringify({ success: false, error: `预设 ${id} 不存在或已删除` }),
              };
            }
            invalidatePresetsIfActive(databaseName);
            return {
              content: JSON.stringify({ success: true, action, presetId: id, deleted: true }),
            };
          }

          default:
            return {
              content: JSON.stringify({ success: false, error: `不支持的 action：${action}` }),
              isParameterError: true,
            };
        }
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  },
];

export const pomodoroToolsProvider: MCPProviderDefinition = {
  id: "pomodoro-tools",
  name: "番茄专注工具",
  description: "查询番茄钟状态、预设与统计，控制专注计时、绑定待办/日程、切换白噪音及管理预设。",
  defaultEnabled: true,
  tools: createTools,
};

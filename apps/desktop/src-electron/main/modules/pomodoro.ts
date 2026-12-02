import {
  PomodoroBindTarget,
  PomodoroCueSettings,
  PomodoroCuePlayback,
  PomodoroPhase,
  PomodoroPreset,
  PomodoroSession,
  RpcMessageType,
  RpcRequestMessage,
  RpcResponseMessage,
} from "@/types";
import BackendWebSocketServer from "../utils/BackendWebSocketServer";
import { playPomodoroCue, setPomodoroAudioState } from "../windows/pomodoro-audio";
import { dismissNotification, routeNotification } from "../windows";
import {
  loadPomodoroCue,
  pomodoroCue,
  updatePomodoroCue,
} from "../services/pomodoro-cue-preferences";
import {
  cueTimes,
  nextPhase,
  phaseMs,
  skipBreak,
  type PhaseStep,
} from "@tau/shared/pomodoro-cycle";
import { notificationT } from "./notification-locale";
import PomodoroSessionTable from "./tables/pomodoro-session";
import PomodoroPresetTable from "./tables/pomodoro-preset";
import databaseModule from "./database";
import { basename } from "node:path";
import { broadcastScheduleChange } from "./schedule-changes";

const CYCLE_NOTIFICATION_ID = "pomodoro-cycle";

export type BackgroundSoundType =
  | null
  | "brook"
  | "birds"
  | "autumn"
  | "tide"
  | "summer"
  | "cafe"
  | "bonfire"
  | "rain";

class PomodoroModule {
  private backendServer: BackendWebSocketServer | null = null;
  private selectedPreset: PomodoroPreset | null = null;
  private activeSession: PomodoroSession | null = null;
  private tickTimer: NodeJS.Timer | null = null;
  private autoStopTriggered = false;
  private backgroundSound: BackgroundSoundType = null;
  private backgroundVolume = 50;
  /** 循环会话的预设快照：开始时固定，运行中改预设不影响本组 */
  private cyclePreset: PomodoroPreset | null = null;
  private cueSeq = 0;

  async init(backendServer: BackendWebSocketServer) {
    this.backendServer = backendServer;

    databaseModule.onDatabaseChange(dbName => {
      console.log(`Database changed to ${dbName}, clearing active session`);
      this.handleDatabaseChange();
    });
    this.startTickTimer();
    void loadPomodoroCue();

    this.backendServer.addMessageHandler(
      "pomodoro:get-selected-preset",
      async (message: RpcRequestMessage) => {
        const { id, method } = message;
        const res: RpcResponseMessage = {
          type: RpcMessageType.Response,
          id,
          method,
          result: this.selectedPreset,
          error: null,
        };
        return res;
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:set-selected-preset",
      async (message: RpcRequestMessage) => {
        const { id, params, method } = message;
        const preset = params as unknown as PomodoroPreset;
        this.setSelectedPreset(preset);
        const res: RpcResponseMessage = {
          type: RpcMessageType.Response,
          id,
          method,
          result: { Ok: true },
          error: null,
        };
        return res;
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:get-active-session",
      async (message: RpcRequestMessage) => {
        const { id, method } = message;
        const res: RpcResponseMessage = {
          type: RpcMessageType.Response,
          id,
          method,
          result: this.activeSession,
          error: null,
        };
        return res;
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:start-session",
      async (message: RpcRequestMessage) => {
        const { id, params, method } = message;

        try {
          if (this.activeSession) {
            throw new Error("Session already started");
          }

          const payload = params as unknown as {
            presetId: number;
            expectedMs?: number;
            target?: PomodoroBindTarget | null;
          };
          const db = this.getDatabase();
          if (!db) throw new Error("Database not connected");
          const preset = PomodoroPresetTable.getById(db, payload.presetId);
          if (!preset) throw new Error(`Preset ${payload.presetId} not found`);
          // 跨域入口只传预设：倒计时时长按预设补算
          const expectedMs =
            payload.expectedMs ??
            (preset.mode === "countdown" ? preset.durationMin * 60_000 : undefined);
          const binding = PomodoroSessionTable.resolveBinding(db, payload.target);

          const now = Date.now();
          const cycled = preset.mode === "countdown" && preset.rounds > 1 && !!expectedMs;
          this.cyclePreset = cycled ? preset : null;
          dismissNotification(CYCLE_NOTIFICATION_ID);
          this.activeSession = {
            id: now,
            presetId: payload.presetId,
            startTime: now,
            endTime: undefined,
            expectedMs,
            focusMs: 0,
            pauseTotalMs: 0,
            pauseCount: 0,
            pauses: [],
            status: "running",
            createTime: now,
            updateTime: now,
            ...binding,
            ...(cycled
              ? {
                  cycle: { cycleId: now, rounds: preset.rounds, round: 1, phase: "focus" as const },
                }
              : {}),
          };

          this.autoStopTriggered = false;
          this.notifyActiveSessionChanged();

          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: this.activeSession,
            error: null,
          };
        } catch (error) {
          console.error("Failed to start session", error);
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: null,
            error: {
              code: 1,
              message:
                (error instanceof Error ? error.message : String(error)) ||
                "Failed to start session",
            },
          };
        }
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:pause-session",
      async (message: RpcRequestMessage) => {
        const { id, method } = message;

        console.log("pomodoro:pause-session", this.activeSession);

        try {
          if (!this.activeSession) {
            throw new Error("No active session");
          }

          if (this.activeSession.status !== "running" || this.activeSession.cycle?.waiting) {
            throw new Error("Session is not running");
          }

          const now = Date.now();
          this.activeSession.pauses.push({ start: now });
          this.activeSession.pauseCount++;
          this.activeSession.status = "paused";
          this.activeSession.updateTime = now;

          this.notifyActiveSessionChanged();

          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: this.activeSession,
            error: null,
          };
        } catch (error) {
          // 走 WebSocket 的请求不经过 IPC 入口，失败只回给界面
          console.error(`[pomodoro] ${method} 处理失败`, error);
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: null,
            error: {
              code: 1,
              message:
                (error instanceof Error ? error.message : String(error)) ||
                "Failed to pause session",
            },
          };
        }
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:resume-session",
      async (message: RpcRequestMessage) => {
        const { id, method } = message;

        try {
          if (!this.activeSession) {
            throw new Error("No active session");
          }

          if (this.activeSession.status !== "paused") {
            throw new Error("Session is not paused");
          }

          const now = Date.now();
          const pauses = this.activeSession.pauses;

          if (pauses.length > 0) {
            const last = pauses[pauses.length - 1];
            if (last && last.end === undefined) {
              last.end = now;
              this.activeSession.pauseTotalMs = pauses.reduce(
                (acc, p) => acc + ((p.end ?? now) - p.start),
                0
              );
            }
          }

          this.activeSession.status = "running";
          this.activeSession.updateTime = now;

          this.notifyActiveSessionChanged();

          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: this.activeSession,
            error: null,
          };
        } catch (error) {
          // 走 WebSocket 的请求不经过 IPC 入口，失败只回给界面
          console.error(`[pomodoro] ${method} 处理失败`, error);
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: null,
            error: {
              code: 1,
              message:
                (error instanceof Error ? error.message : String(error)) ||
                "Failed to resume session",
            },
          };
        }
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:update-binding",
      async (message: RpcRequestMessage) => {
        const { id, params, method } = message;
        try {
          if (!this.activeSession) throw new Error("No active session");
          const db = this.getDatabase();
          if (!db) throw new Error("Database not connected");
          const { target } = params as unknown as { target: PomodoroBindTarget | null };
          const binding = PomodoroSessionTable.resolveBinding(db, target);
          // 三列整体覆盖：清除绑定时也要把旧值置空
          this.activeSession = {
            ...this.activeSession,
            boundEventId: binding.boundEventId,
            boundTodoId: binding.boundTodoId,
            boundTitle: binding.boundTitle,
            updateTime: Date.now(),
          };
          this.notifyActiveSessionChanged();
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: this.activeSession,
            error: null,
          };
        } catch (error) {
          // 走 WebSocket 的请求不经过 IPC 入口，失败只回给界面
          console.error(`[pomodoro] ${method} 处理失败`, error);
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: null,
            error: {
              code: 1,
              message:
                (error instanceof Error ? error.message : String(error)) ||
                "Failed to update binding",
            },
          };
        }
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:stop-session",
      async (message: RpcRequestMessage) => {
        const { id, params, method } = message;

        try {
          const payload = params as unknown as { asComplete?: boolean } | undefined;

          const asComplete = payload && payload.asComplete === false ? false : true;
          const savedSession = await this.stopSession(asComplete);

          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: savedSession,
            error: null,
          };
        } catch (error) {
          // 走 WebSocket 的请求不经过 IPC 入口，失败只回给界面
          console.error(`[pomodoro] ${method} 处理失败`, error);
          return {
            type: RpcMessageType.Response,
            id,
            method,
            result: null,
            error: {
              code: 1,
              message:
                (error instanceof Error ? error.message : String(error)) ||
                "Failed to stop session",
            },
          };
        }
      }
    );

    this.backendServer.addMessageHandler("pomodoro:skip-break", message =>
      this.respond(message, () => this.skipBreak())
    );
    this.backendServer.addMessageHandler("pomodoro:advance", message =>
      this.respond(message, () => this.advance())
    );
    this.backendServer.addMessageHandler("pomodoro:get-cue", async message =>
      this.respond(message, async () => {
        await loadPomodoroCue();
        return pomodoroCue();
      })
    );
    this.backendServer.addMessageHandler("pomodoro:set-cue", message =>
      this.respond(message, async () => {
        const { preview, ...patch } = (message.params ?? {}) as Partial<PomodoroCueSettings> & {
          preview?: boolean;
        };
        const next = await updatePomodoroCue(patch);
        if (preview) this.playCue(1);
        return next;
      })
    );

    this.backendServer.addMessageHandler(
      "pomodoro:get-background-sound",
      async (message: RpcRequestMessage) => {
        const { id, method } = message;
        return {
          type: RpcMessageType.Response,
          id,
          method,
          result: {
            backgroundSound: this.backgroundSound,
            backgroundVolume: this.backgroundVolume,
          },
          error: null,
        };
      }
    );

    this.backendServer.addMessageHandler(
      "pomodoro:set-background-sound",
      async (message: RpcRequestMessage) => {
        const { id, params, method } = message;
        const payload = params as unknown as {
          backgroundSound?: BackgroundSoundType;
          backgroundVolume?: number;
        };

        if (payload.backgroundSound !== undefined) {
          this.backgroundSound = payload.backgroundSound;
        }
        if (payload.backgroundVolume !== undefined) {
          this.backgroundVolume = payload.backgroundVolume;
        }

        this.notifyBackgroundSoundChanged();

        return {
          type: RpcMessageType.Response,
          id,
          method,
          result: {
            backgroundSound: this.backgroundSound,
            backgroundVolume: this.backgroundVolume,
          },
          error: null,
        };
      }
    );
  }

  private async respond(
    message: RpcRequestMessage,
    run: () => unknown
  ): Promise<RpcResponseMessage> {
    const { id, method } = message;
    try {
      return { type: RpcMessageType.Response, id, method, result: await run(), error: null };
    } catch (error) {
      // 走 WebSocket 的请求不经过 IPC 入口，失败只回给界面
      console.error(`[pomodoro] ${method} 处理失败`, error);
      return {
        type: RpcMessageType.Response,
        id,
        method,
        result: null,
        error: { code: 1, message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  private playCue(times: number) {
    const { sound, volume } = pomodoroCue();
    if (!sound || volume <= 0) return;
    const cue: PomodoroCuePlayback = { seq: ++this.cueSeq, sound, volume, times };
    playPomodoroCue(cue);
  }

  /** 进入一个阶段：重置计时字段，循环信息原样带上 */
  private enterPhase(phase: PomodoroPhase, round: number) {
    const session = this.activeSession;
    const preset = this.cyclePreset;
    if (!session?.cycle || !preset) return;
    const now = Date.now();
    this.activeSession = {
      ...session,
      id: now,
      startTime: now,
      expectedMs: phaseMs(preset, preset.durationMin, phase),
      focusMs: 0,
      pauseTotalMs: 0,
      pauseCount: 0,
      pauses: [],
      status: "running",
      updateTime: now,
      cycle: { ...session.cycle, phase, round, waiting: undefined },
    };
    this.autoStopTriggered = false;
    this.notifyActiveSessionChanged();
  }

  private endCycle() {
    this.activeSession = null;
    this.cyclePreset = null;
    this.notifyActiveSessionChanged();
  }

  /** 走到下一步：自动接续或停住等确认 */
  private goTo(step: PhaseStep) {
    const session = this.activeSession;
    if (!session?.cycle) return;
    if (step.kind === "done") return this.endCycle();
    if (this.cyclePreset?.autoAdvance) return this.enterPhase(step.phase, step.round);
    const now = Date.now();
    this.activeSession = {
      ...session,
      updateTime: now,
      cycle: { ...session.cycle, waiting: { next: step.phase } },
    };
    this.notifyActiveSessionChanged();
  }

  /** 循环阶段到点 */
  private async completeCyclePhase() {
    const session = this.activeSession;
    const preset = this.cyclePreset;
    if (!session?.cycle || !preset) return;
    const { phase } = session.cycle;
    if (phase === "focus") this.saveFocusRecord(session, "completed");
    const step = nextPhase(preset, session.cycle);
    this.playCue(cueTimes(phase, step));
    this.notifyCycleStep(session, phase, step);
    this.goTo(step);
  }

  private skipBreak() {
    const session = this.activeSession;
    if (!session?.cycle) throw new Error("No active cycle");
    const step = skipBreak(session.cycle);
    if (!step) throw new Error("Not in a break");
    dismissNotification(CYCLE_NOTIFICATION_ID);
    if (step.kind === "done") this.endCycle();
    else this.enterPhase(step.phase, step.round);
    return this.activeSession;
  }

  private advance() {
    const session = this.activeSession;
    const next = session?.cycle?.waiting?.next;
    if (!session?.cycle || !next) throw new Error("Not waiting");
    dismissNotification(CYCLE_NOTIFICATION_ID);
    // 等确认停在专注结束后时 round 还是上一轮，进入专注要 +1
    const round = next === "focus" ? session.cycle.round + 1 : session.cycle.round;
    this.enterPhase(next, round);
    return this.activeSession;
  }

  /** 阶段切换通知：仍按分流规则，主窗口在前台时进应用内卡栈 */
  private notifyCycleStep(session: PomodoroSession, from: PomodoroPhase, step: PhaseStep) {
    const cycle = session.cycle;
    if (!cycle) return;
    const minutes = (ms: number) => Math.round(ms / 60_000);
    try {
      if (step.kind === "done") {
        routeNotification(
          {
            id: CYCLE_NOTIFICATION_ID,
            title: notificationT("pomodoro.cycleDone", { rounds: cycle.rounds }),
            body: session.boundTitle ?? this.cyclePreset?.name,
            icon: "timer",
            tone: "ok",
            sticky: true,
          },
          { kind: "main" }
        );
        return;
      }
      const waiting = !this.cyclePreset?.autoAdvance;
      const preset = this.cyclePreset;
      if (!preset) return;
      const nextMinutes = minutes(phaseMs(preset, preset.durationMin, step.phase));
      const title =
        from === "focus"
          ? notificationT(
              step.phase === "long-break" ? "pomodoro.longBreakNext" : "pomodoro.breakNext",
              { round: cycle.round, minutes: nextMinutes }
            )
          : notificationT("pomodoro.focusNext", { round: step.round });
      const isBreak = step.phase !== "focus";
      const actions: { label: string; primary?: boolean }[] = [];
      // 处理函数在状态已变时抛错，由通知卡展示失败
      const handlers: (() => void)[] = [];
      if (waiting) {
        actions.push({
          label: notificationT(isBreak ? "pomodoro.startBreak" : "pomodoro.startFocus"),
          primary: true,
        });
        handlers.push(() => {
          this.advance();
        });
      }
      if (isBreak) {
        actions.push({ label: notificationT("pomodoro.skipBreak") });
        handlers.push(() => {
          this.skipBreak();
        });
      }
      routeNotification(
        {
          id: CYCLE_NOTIFICATION_ID,
          title,
          body: session.boundTitle ?? preset.name,
          icon: "timer",
          actions,
          sticky: waiting,
        },
        { kind: "main", handlers }
      );
    } catch (error) {
      console.error("[pomodoro] 阶段通知发送失败", error);
    }
  }

  private getDatabase() {
    return databaseModule.getCurrentDatabase();
  }

  private handleDatabaseChange(): void {
    if (this.activeSession) this.endCycle();
  }

  private setSelectedPreset(preset: PomodoroPreset | null) {
    this.selectedPreset = preset;
    if (this.backendServer) {
      this.backendServer.sendNotification("pomodoro:selected-preset-changed", preset);
    }
  }

  private syncAudio() {
    setPomodoroAudioState({
      status: this.activeSession?.status ?? null,
      sound: this.backgroundSound,
      volume: this.backgroundVolume,
    });
  }

  private notifyActiveSessionChanged() {
    this.syncAudio();
    if (this.backendServer) {
      this.backendServer.sendNotification("pomodoro:active-session-changed", this.activeSession);
    }
  }

  private notifyBackgroundSoundChanged() {
    this.syncAudio();
    if (this.backendServer) {
      this.backendServer.sendNotification("pomodoro:background-sound-changed", {
        backgroundSound: this.backgroundSound,
        backgroundVolume: this.backgroundVolume,
      });
    }
  }

  private async autoStopSession() {
    try {
      if (this.activeSession?.cycle) {
        await this.completeCyclePhase();
        return;
      }
      if (this.activeSession) this.playCue(3);
      const result = await this.stopSession(true);
      if (result) {
        console.log("Auto stop completed, session saved:", result.id);
      }
    } catch (error) {
      console.error("Failed to auto stop session:", error);
    }
  }

  /** 结束整组或单次：专注阶段按 5 分钟门槛落库；休息 / 等确认中直接收组 */
  private async stopSession(asComplete: boolean): Promise<PomodoroSession | null> {
    const session = this.activeSession;
    if (!session) {
      throw new Error("No active session");
    }
    dismissNotification(CYCLE_NOTIFICATION_ID);
    if (session.cycle && (session.cycle.phase !== "focus" || session.cycle.waiting)) {
      this.endCycle();
      return null;
    }
    const saved = this.saveFocusRecord(session, asComplete ? "completed" : "stopped", {
      notify: !session.cycle,
    });
    this.endCycle();
    return saved;
  }

  /**
   * 把一个专注阶段落库：写记录与日历事件。不足 5 分钟不落库返回 null。
   * 落库失败时抛错并收组，不让循环在缺记录的情况下继续。
   */
  private saveFocusRecord(
    session: PomodoroSession,
    status: "completed" | "stopped",
    options: { notify?: boolean } = {}
  ): PomodoroSession | null {
    const db = this.getDatabase();
    if (!db) {
      this.endCycle();
      throw new Error("Database not connected");
    }

    const now = Date.now();
    const pauses = session.pauses.map(p => (p.end === undefined ? { ...p, end: now } : p));
    const pauseTotalMs = pauses.reduce((acc, p) => acc + ((p.end ?? now) - p.start), 0);
    let focusMs = Math.max(0, now - session.startTime - pauseTotalMs);
    // 到点自动结束按秒 tick，可能多出不到一秒
    if (status === "completed" && session.expectedMs && focusMs > session.expectedMs)
      focusMs = session.expectedMs;

    // 如果专注时长小于 5 分钟，不保存记录
    const FIVE_MINUTES_MS = 5 * 60 * 1000;
    if (focusMs < FIVE_MINUTES_MS) return null;

    let savedSession: PomodoroSession;
    try {
      const { boundEventId, boundTodoId, boundTitle } = session;
      savedSession = PomodoroSessionTable.insertCompletedSession(db, {
        ...PomodoroSessionTable.refreshBinding(db, { boundEventId, boundTodoId, boundTitle }),
        presetId: session.presetId,
        startTime: session.startTime,
        endTime: now,
        expectedMs: session.expectedMs,
        focusMs,
        pauseTotalMs,
        pauseCount: session.pauseCount,
        pauses,
        status,
        cycleId: session.cycle?.cycleId,
        cycleRound: session.cycle?.round,
      });
    } catch (error) {
      this.endCycle();
      throw error;
    }

    // 创建日历事件
    try {
      if (PomodoroSessionTable.writeCalendarEvents(db, savedSession.id).length > 0) {
        broadcastScheduleChange(basename(db.name));
      }
    } catch (e) {
      console.error("Failed to create calendar event:", e);
    }

    if (options.notify === false) return savedSession;
    // 会话结束回报经通知分流；发在模块层而非 tables 层（tables 拉进窗口模块图会成环）
    try {
      routeNotification(
        {
          id: "pomodoro-session-end",
          title:
            status === "completed"
              ? notificationT("pomodoro.completed")
              : notificationT("pomodoro.ended"),
          body: notificationT("pomodoro.focusMinutes", {
            minutes: Math.round(focusMs / 60000),
          }),
          icon: "timer",
          sticky: true,
        },
        { kind: "main" }
      );
    } catch (error) {
      // 通知失败不影响会话落库，但用户就收不到完成提示
      console.error("[pomodoro] 会话结束通知发送失败", error);
    }
    return savedSession;
  }

  private startTickTimer() {
    if (this.tickTimer) return;

    this.tickTimer = setInterval(() => {
      if (this.activeSession && this.backendServer) {
        const now = Date.now();

        let pauseTotalMs = this.activeSession.pauseTotalMs;
        if (this.activeSession.status === "paused") {
          const last = this.activeSession.pauses[this.activeSession.pauses.length - 1];
          if (last && last.end === undefined) {
            pauseTotalMs += now - last.start;
          }
        }

        const elapsedMs = Math.max(0, now - this.activeSession.startTime - pauseTotalMs);

        let remainMs: number | undefined;
        if (this.activeSession.expectedMs) {
          remainMs = Math.max(0, this.activeSession.expectedMs - elapsedMs);

          // 倒计时模式：当剩余时间为 0 且未触发过自动停止时，自动结束会话
          if (
            remainMs === 0 &&
            !this.autoStopTriggered &&
            this.activeSession.status === "running" &&
            !this.activeSession.cycle?.waiting
          ) {
            this.autoStopTriggered = true;
            // 异步执行停止操作，避免阻塞 tick
            this.autoStopSession().catch(e => {
              console.error("Failed to auto stop session:", e);
            });
          }
        }

        this.backendServer.sendNotification("pomodoro:tick", {
          session: this.activeSession,
          elapsedMs,
          remainMs,
        });
      }
    }, 1000);
  }
}

export default new PomodoroModule();

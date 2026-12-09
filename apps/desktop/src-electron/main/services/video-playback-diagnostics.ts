import { ipcMain, BrowserWindow, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import {
  VIDEO_DIAGNOSTICS_ATTRIBUTE,
  VIDEO_DIAGNOSTICS_CHANNEL,
  VIDEO_DIAGNOSTICS_FLUSH,
} from "@tau/shared/media-diagnostics";
import {
  parseVideoDiagnosticMessage,
  type VideoEnvironment,
  type VideoNativeEvidence,
} from "../../../shared/video-playback-diagnostics";
import type { PerfContext, PerfSource } from "../../../shared/perf-diagnostics";
import { acquireRendererDebugger, type RendererDebuggerLease } from "./renderer-debugger";
import { applyNativeMediaEvent, recordObject } from "./video-native-events";
import { VideoPlaybackStore } from "./video-playback-store";
import { probeVideoSource, stopVideoSourceProbe } from "./video-source-probe";

interface NativePlayer {
  evidence: VideoNativeEvidence;
  marker?: string;
  resolving?: boolean;
  refreshed?: boolean;
}
interface WindowState {
  contents: WebContents;
  players: Map<string, NativePlayer>;
  active: Set<string>;
  lease?: RendererDebuggerLease;
  connecting?: Promise<void>;
  refreshing?: Promise<void>;
  refreshTimer?: ReturnType<typeof setTimeout>;
  refreshAt: number;
  cleanup?: () => void;
}
interface Options {
  environment: () => VideoEnvironment;
  context: (id: number) => PerfContext;
  source: (contents: WebContents) => PerfSource;
  anomaly: ConstructorParameters<typeof VideoPlaybackStore>[0]["anomaly"];
  changed: () => void;
}

export class VideoPlaybackDiagnostics {
  readonly store: VideoPlaybackStore;
  private windows = new Map<number, WindowState>();
  private rates = new Map<number, { second: number; count: number }>();
  private acknowledgements = new Map<string, { windowId: number; finish: () => void }>();
  private stopped = false;
  constructor(private options: Options) {
    this.store = new VideoPlaybackStore({ ...options, probe: probeVideoSource });
  }
  private receive = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (
      this.stopped ||
      event.senderFrame !== event.sender.mainFrame ||
      !BrowserWindow.fromWebContents(event.sender)
    )
      return;
    const contents = event.sender;
    const second = Math.floor(Date.now() / 1000);
    const rate = this.rates.get(contents.id);
    const bucket = rate?.second === second ? rate : { second, count: 0 };
    this.rates.set(contents.id, bucket);
    if (++bucket.count > 32) {
      this.store.drop();
      return;
    }
    const message = parseVideoDiagnosticMessage(raw);
    if (!message) {
      this.store.drop();
      return;
    }
    this.store.receive(message, this.options.source(contents), this.options.context(contents.id));
    const marker = `${message.playbackId}:${message.generation}`;
    if (message.event === "start" && !this.store.isActive(contents.id, marker)) return;
    let state = this.windows.get(contents.id);
    if (message.event === "start" && !state && this.windows.size < 16) {
      state = { contents, players: new Map(), active: new Set(), refreshAt: 0 };
      this.windows.set(contents.id, state);
      const current = state;
      const destroyed = () => {
        if (this.windows.get(contents.id) === current) this.closeWindow(contents.id);
      };
      const gone = () => {
        if (this.windows.get(contents.id) !== current) return;
        this.store.failure(contents.id, "RendererProcessExited");
        this.store.status(contents.id, "unavailable", "renderer-exited");
        this.closeWindow(contents.id);
      };
      contents.once("destroyed", destroyed);
      contents.on("render-process-gone", gone);
      state.cleanup = () => {
        contents.removeListener("destroyed", destroyed);
        contents.removeListener("render-process-gone", gone);
      };
    }
    if (!state) return;
    if (message.event === "start") {
      for (const active of state.active)
        if (active.startsWith(message.playbackId + ":")) state.active.delete(active);
      state.active.add(marker);
    }
    if (message.event === "dispose") state.active.delete(marker);
    if (!state.active.size) {
      this.release(state);
      return;
    }
    void this.connect(state);
    if (["start", "loadedmetadata", "error"].includes(message.event)) this.refresh(state);
  };
  private acknowledged = (event: Electron.IpcMainEvent, id: unknown) => {
    if (typeof id !== "string") return;
    const pending = this.acknowledgements.get(id);
    if (pending?.windowId === event.sender.id) pending.finish();
  };
  start() {
    ipcMain.on(VIDEO_DIAGNOSTICS_CHANNEL, this.receive);
    ipcMain.on(VIDEO_DIAGNOSTICS_FLUSH, this.acknowledged);
  }
  private connect(state: WindowState): Promise<void> {
    if (state.lease?.alive()) return Promise.resolve();
    if (state.connecting) return state.connecting;
    state.connecting = (async () => {
      try {
        if (this.stopped || state.contents.isDestroyed()) return;
        const lease = acquireRendererDebugger(state.contents, "media");
        state.lease = lease;
        lease.onDetach(() => {
          this.store.status(state.contents.id, "unavailable", "debugger-detached");
          lease.release();
          state.lease = undefined;
        });
        lease.onMessage((method, params) => {
          if (method.startsWith("Media.") && recordObject(params))
            this.native(state, method, params);
        });
        this.store.status(state.contents.id, "unbound", "player-not-associated");
        await lease.send("Media.enable");
      } catch (error) {
        state.lease?.release();
        state.lease = undefined;
        const reason =
          error instanceof Error && error.message === "debugger-busy"
            ? "debugger-busy"
            : "media-domain-unavailable";
        this.store.status(state.contents.id, "unavailable", reason);
      }
    })().finally(() => {
      state.connecting = undefined;
    });
    return state.connecting;
  }
  private refresh(state: WindowState) {
    if (state.refreshTimer || state.refreshing || !state.active.size) return;
    state.refreshTimer = setTimeout(
      () => {
        state.refreshTimer = undefined;
        state.refreshing = (async () => {
          await this.connect(state);
          const lease = state.lease;
          if (!lease?.alive()) return;
          state.refreshAt = Date.now();
          // 初始 playerCreated 可能先于 DOM 绑定；重订阅让 Chromium 补发节点身份。
          await lease.send("Media.disable");
          await lease.send("Media.enable");
        })()
          .catch(() => this.store.status(state.contents.id, "unavailable", "media-refresh-failed"))
          .finally(() => {
            state.refreshing = undefined;
          });
      },
      Math.max(100, 500 - (Date.now() - state.refreshAt))
    );
  }
  private native(state: WindowState, method: string, params: Record<string, unknown>) {
    if (method === "Media.playerCreated" && recordObject(params.player)) {
      const id = params.player.playerId;
      if (typeof id !== "string" || id.length > 128) return;
      const player = state.players.get(id) ?? {
        evidence: { status: "unbound", decoders: [], errors: [] },
      };
      state.players.set(id, player);
      while (state.players.size > 32) {
        state.players.delete(state.players.keys().next().value as string);
        this.store.drop();
      }
      const nodeId = params.player.domNodeId;
      if (typeof nodeId === "number") void this.bind(state, player, nodeId);
      else if (!player.refreshed) {
        player.refreshed = true;
        this.refresh(state);
      }
      this.store.unboundPlayers = [...this.windows.values()].reduce(
        (count, window) => count + [...window.players.values()].filter(row => !row.marker).length,
        0
      );
      return;
    }
    if (typeof params.playerId !== "string") return;
    const player = state.players.get(params.playerId);
    if (!player) return;
    applyNativeMediaEvent(player.evidence, method, params, Date.now());
    if (player.marker) this.store.native(state.contents.id, player.marker, player.evidence);
  }
  private async bind(state: WindowState, player: NativePlayer, nodeId: number) {
    const lease = state.lease;
    if (!lease?.alive() || player.resolving) return;
    player.resolving = true;
    let objectId: string | undefined;
    try {
      const node = await lease.send("DOM.resolveNode", { backendNodeId: nodeId });
      if (
        !recordObject(node) ||
        !recordObject(node.object) ||
        typeof node.object.objectId !== "string"
      )
        return;
      objectId = node.object.objectId;
      const value = await lease.send("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: "function(name) { return this.getAttribute(name); }",
        arguments: [{ value: VIDEO_DIAGNOSTICS_ATTRIBUTE }],
        returnByValue: true,
      });
      if (
        !recordObject(value) ||
        !recordObject(value.result) ||
        typeof value.result.value !== "string" ||
        !/^[a-f0-9-]{36}:\d{1,7}$/.test(value.result.value)
      )
        return;
      const marker = value.result.value;
      if (!state.active.has(marker)) return;
      player.marker = marker;
      player.evidence.status = "available";
      player.evidence.reason = undefined;
      this.store.native(state.contents.id, marker, player.evidence);
      this.store.unboundPlayers = [...this.windows.values()].reduce(
        (count, window) => count + [...window.players.values()].filter(row => !row.marker).length,
        0
      );
    } catch {
      // 节点销毁或换源时关联可能失效；不把无身份的证据贴到其他视频。
    } finally {
      player.resolving = false;
      if (objectId && lease.alive())
        void lease.send("Runtime.releaseObject", { objectId }).catch(() => undefined);
    }
  }
  async feedback(windowId?: number) {
    const windows = [...this.windows.values()].filter(
      state => state.active.size && (windowId === undefined || state.contents.id === windowId)
    );
    await Promise.all(
      windows.map(
        state =>
          new Promise<void>(resolve => {
            if (state.contents.isDestroyed()) {
              resolve();
              return;
            }
            if (this.acknowledgements.size >= 32) {
              this.store.drop();
              resolve();
              return;
            }
            const id = randomUUID();
            const finish = () => {
              clearTimeout(timer);
              this.acknowledgements.delete(id);
              resolve();
            };
            const timer = setTimeout(finish, 250);
            this.acknowledgements.set(id, { windowId: state.contents.id, finish });
            state.contents.send(VIDEO_DIAGNOSTICS_FLUSH, id);
            this.refresh(state);
          })
      )
    );
    this.store.feedback(windowId);
    await this.store.settleProbes();
  }
  gpuExited() {
    for (const state of this.windows.values())
      this.store.failure(state.contents.id, "GpuProcessExited");
  }
  private release(state: WindowState) {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = undefined;
    const lease = state.lease;
    state.lease = undefined;
    if (lease?.alive()) void lease.send("Media.disable").catch(() => undefined);
    lease?.release();
  }
  private closeWindow(id: number) {
    const state = this.windows.get(id);
    if (!state) return;
    this.release(state);
    state.cleanup?.();
    this.windows.delete(id);
    this.rates.delete(id);
    this.store.closeWindow(id);
  }
  close() {
    this.stopped = true;
    stopVideoSourceProbe();
    ipcMain.removeListener(VIDEO_DIAGNOSTICS_CHANNEL, this.receive);
    ipcMain.removeListener(VIDEO_DIAGNOSTICS_FLUSH, this.acknowledged);
    for (const id of this.windows.keys()) this.closeWindow(id);
    for (const pending of this.acknowledgements.values()) pending.finish();
  }
}

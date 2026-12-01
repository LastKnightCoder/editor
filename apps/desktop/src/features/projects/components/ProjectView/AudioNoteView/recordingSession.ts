/**
 * 音频笔记录音会话：应用级单例，不挂在页面上——切到别的页面、条目照常录。
 * MediaRecorder 每秒交出一段 Opus/WebM，经主进程追加写盘；暂停期间不计时，
 * 笔记里的时间戳取已录时长，结束后与音频时间轴一致。同时只有一个录音。
 */

import { create } from "zustand";
import { toast } from "@tau/ui";
import { invoke } from "@/electron";
import type { AudioNote } from "@/types";
import { projectAudioT } from "./binding";

const TIMESLICE_MS = 1000;
const MIME = "audio/webm;codecs=opus";

interface ActiveRecording {
  sessionId: string;
  audioNoteId: number;
  database: string;
  paused: boolean;
  /** 已录时长（不含暂停），截至 since */
  elapsedMs: number;
  /** 最近一次继续录音的时刻；暂停中为 null */
  since: number | null;
}

interface RecordingState {
  active: ActiveRecording | null;
  /** 刚建好、打开页面就该开始录的音频笔记 */
  autoStart: Set<number>;
  start(audioNoteId: number, database: string): Promise<void>;
  pause(): void;
  resume(): void;
  stop(): Promise<AudioNote | null>;
}

let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
/** 分段按顺序写盘；结束前等最后一段写完 */
let writing: Promise<unknown> = Promise.resolve();

/** 录音中的麦克风流，供录音条画实时电平 */
export const recordingStream = () => stream;

export const recordedMs = (active: ActiveRecording, now = Date.now()) =>
  active.elapsedMs + (active.since === null ? 0 : now - active.since);

const release = () => {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  recorder = null;
};

export const useRecordingSession = create<RecordingState>((set, get) => ({
  active: null,
  autoStart: new Set(),

  async start(audioNoteId, database) {
    if (get().active) {
      toast.info(projectAudioT("record.busy"));
      return;
    }
    get().autoStart.delete(audioNoteId);
    const allowed = await invoke<boolean>("audio-recording:request-permission");
    if (!allowed) {
      toast.error(projectAudioT("record.denied"));
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      console.error("Failed to open microphone:", error);
      toast.error(projectAudioT("record.denied"));
      return;
    }
    const sessionId = await invoke<string>("audio-recording:start", { audioNoteId, database });
    recorder = new MediaRecorder(
      stream,
      MediaRecorder.isTypeSupported(MIME) ? { mimeType: MIME } : {}
    );
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      const chunk = event.data;
      writing = writing
        .then(() => chunk.arrayBuffer())
        .then(buffer => invoke("audio-recording:append", sessionId, new Uint8Array(buffer)))
        .catch(error => {
          console.error("Failed to write recording chunk:", error);
          get().pause();
          toast.error(projectAudioT("record.writeFailed"));
        });
    };
    // 设备断开时暂停，已录部分保留
    stream.getTracks().forEach(track => {
      track.onended = () => {
        if (get().active && !get().active?.paused) {
          get().pause();
          toast.warning(projectAudioT("record.deviceLost"));
        }
      };
    });
    recorder.start(TIMESLICE_MS);
    set({
      active: { sessionId, audioNoteId, database, paused: false, elapsedMs: 0, since: Date.now() },
    });
  },

  pause() {
    const active = get().active;
    if (!active || active.paused || !recorder) return;
    if (recorder.state === "recording") recorder.pause();
    set({ active: { ...active, paused: true, elapsedMs: recordedMs(active), since: null } });
  },

  resume() {
    const active = get().active;
    if (!active || !active.paused || !recorder) return;
    recorder.resume();
    set({ active: { ...active, paused: false, since: Date.now() } });
  },

  async stop() {
    const active = get().active;
    if (!active || !recorder) return null;
    const durationMs = recordedMs(active);
    const current = recorder;
    // 等最后一段交出来再结束会话
    await new Promise<void>(resolve => {
      current.onstop = () => resolve();
      current.stop();
    });
    await writing;
    release();
    set({ active: null });
    try {
      return await invoke<AudioNote>("audio-recording:finish", active.sessionId, durationMs);
    } catch (error) {
      console.error("Failed to finish recording:", error);
      toast.error(projectAudioT("record.finishFailed"));
      return null;
    }
  },
}));

export interface PendingRecording {
  sessionId: string;
  audioNoteId: number;
  database: string;
  startedAt: number;
  bytes: number;
}

export const listPendingRecordings = () => invoke<PendingRecording[]>("audio-recording:pending");

export const recoverRecording = (sessionId: string) =>
  invoke<AudioNote>("audio-recording:finish", sessionId);

export const discardRecording = (sessionId: string) =>
  invoke<void>("audio-recording:discard", sessionId);

/** 退出或关闭窗口前确认（录音中） */
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", event => {
    if (useRecordingSession.getState().active) event.preventDefault();
  });

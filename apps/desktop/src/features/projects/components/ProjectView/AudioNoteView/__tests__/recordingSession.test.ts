import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invokingCommandScope, rememberDatabaseConnection } from "@/services/command-context";
import { useRecordingSession } from "../recordingSession";

const wire = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/electron", () => ({ invoke: wire.invoke }));

class Recorder {
  static instances: Recorder[] = [];
  static isTypeSupported() {
    return true;
  }
  state = "inactive";
  onstop?: () => void;
  ondataavailable?: (event: {
    data: { size: number; arrayBuffer(): Promise<ArrayBuffer> };
  }) => void;
  constructor() {
    Recorder.instances.push(this);
  }
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    queueMicrotask(() => this.onstop?.());
  }
}

const track = { stop: vi.fn(), onended: null };
const getUserMedia = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  Recorder.instances = [];
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  getUserMedia.mockResolvedValue({ getTracks: () => [track] });
  rememberDatabaseConnection({ databaseName: "origin.db", connectionId: "origin-connection" });
  useRecordingSession.setState({ active: null, starting: false, autoStart: new Set() });
  wire.invoke.mockImplementation(async channel => {
    if (channel === "audio-recording:request-permission") return true;
    if (channel === "audio-recording:start") return "session";
    return { id: 7, metaInfo: { type: "recording", resourcePath: "saved.webm" } };
  });
});
afterEach(() => vi.unstubAllGlobals());

it("启动尚未完成时重复开始只打开一份麦克风", async () => {
  let permission!: (allowed: boolean) => void;
  wire.invoke.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        permission = resolve;
      })
  );
  const first = useRecordingSession.getState().start(7, "origin.db");
  await useRecordingSession.getState().start(7, "origin.db");
  permission(true);
  await first;
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  await useRecordingSession.getState().stop();
  expect(track.stop).toHaveBeenCalledTimes(1);
});

it("写盘启动失败时关闭已打开的麦克风并允许重试", async () => {
  wire.invoke.mockImplementation(async channel => {
    if (channel === "audio-recording:request-permission") return true;
    throw new Error("disk full");
  });
  await useRecordingSession.getState().start(7, "origin.db");
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(useRecordingSession.getState()).toMatchObject({ active: null, starting: false });
});

it("切库后分段和收尾仍写原连接且写库完成前保持收尾状态", async () => {
  const scopes: Array<{ channel: string; database?: string }> = [];
  let finish!: (note: object) => void;
  wire.invoke.mockImplementation((channel: string) => {
    scopes.push({ channel, database: invokingCommandScope()?.databaseName });
    if (channel === "audio-recording:request-permission") return Promise.resolve(true);
    if (channel === "audio-recording:start") return Promise.resolve("session");
    if (channel === "audio-recording:finish")
      return new Promise(resolve => {
        finish = resolve;
      });
    return Promise.resolve();
  });
  await useRecordingSession.getState().start(7, "origin.db");
  rememberDatabaseConnection({ databaseName: "other.db", connectionId: "other-connection" });
  Recorder.instances[0].ondataavailable?.({
    data: {
      size: 3,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    },
  });
  const stopping = useRecordingSession.getState().stop();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(useRecordingSession.getState().active).toMatchObject({
    finishing: true,
    database: "origin.db",
  });
  expect(
    scopes.filter(item =>
      ["audio-recording:append", "audio-recording:finish"].includes(item.channel)
    )
  ).toEqual([
    { channel: "audio-recording:append", database: "origin.db" },
    { channel: "audio-recording:finish", database: "origin.db" },
  ]);
  finish({ id: 7 });
  expect(await stopping).toEqual({ id: 7 });
  expect(useRecordingSession.getState().active).toBeNull();
});

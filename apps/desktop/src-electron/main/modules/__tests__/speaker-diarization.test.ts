import { EventEmitter } from "node:events";
import { beforeEach, expect, it, vi } from "vitest";
import module from "../speaker-diarization";

type Handler = (
  event: { sender: EventEmitter & { id: number } },
  id: string,
  path?: string
) => unknown;

const wire = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  diarize: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: never) => wire.handlers.set(channel, handler) },
}));
vi.mock("../../services/speaker-diarization", () => ({
  diarize: wire.diarize,
  diarizationStatus: vi.fn(),
  installDiarization: vi.fn(),
  removeDiarization: vi.fn(),
}));

function handler(channel: string): Handler {
  const current = wire.handlers.get(channel);
  if (!current) throw new Error(`Missing handler ${channel}`);
  return current;
}
let signal: AbortSignal;
beforeEach(() => {
  wire.handlers.clear();
  module.init();
  wire.diarize.mockImplementation((_path, options) => {
    signal = options.signal;
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })
    );
  });
});

it("取消只中止发起窗口自己的分离任务", async () => {
  const sender = Object.assign(new EventEmitter(), { id: 1 });
  const task = handler("speaker-diarization:run")({ sender }, "request", "/source.wav");
  const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
  handler("speaker-diarization:cancel")(
    { sender: Object.assign(new EventEmitter(), { id: 2 }) },
    "request"
  );
  expect(signal.aborted).toBe(false);
  handler("speaker-diarization:cancel")({ sender }, "request");
  await rejected;
  expect(signal.aborted).toBe(true);
});

it.each(["destroyed", "render-process-gone", "did-navigate"])(
  "窗口发生 %s 后释放仍在执行的分离任务",
  async event => {
    const sender = Object.assign(new EventEmitter(), { id: 1 });
    const task = handler("speaker-diarization:run")({ sender }, "request", "/source.wav");
    const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
    sender.emit(event);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(sender.eventNames()).toEqual([]);
  }
);

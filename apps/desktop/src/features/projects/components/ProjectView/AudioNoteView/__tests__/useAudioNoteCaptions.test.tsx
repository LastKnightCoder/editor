import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AudioNote } from "@/types";
import {
  currentCommandScope,
  rememberDatabaseConnection,
  updateDatabaseConnection,
} from "@/services/command-context";
import { useAudioNoteCaptions } from "../useAudioNoteCaptions";

const wire = vi.hoisted(() => ({ call: vi.fn(), save: vi.fn(), database: "audio-captions.db" }));
vi.mock("@/commands/plugin-audio", () => ({ callPluginAudio: wire.call }));
vi.mock("@/commands/audio-notes", () => ({ importAudioNoteCaptions: wire.save }));
vi.mock("@/hooks/useAudioProviders", () => ({
  useAudioProviders: () => ({ providers: [{ id: "audio.test" }] }),
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: (select: (value: unknown) => unknown) =>
    select({ setting: { database: { active: wire.database } } }),
}));

const note: AudioNote = {
  id: 1,
  createTime: 1,
  updateTime: 2,
  speakers: {},
  metaInfo: { type: "audio.test", id: "a" },
};
const captions = { segments: [{ text: "captions", start: 0, end: 1000 }] };
const saved: AudioNote = { ...note, transcript: "captions", transcriptSegments: captions.segments };
let cleanup: (() => void) | undefined;

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.createElement("div"));
  const onSaved = vi.fn();
  function Harness({ value, manual }: { value: AudioNote; manual: boolean }) {
    useAudioNoteCaptions(value, manual, onSaved);
    return null;
  }
  const rerender = (value = note, manual = false) =>
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <Harness value={value} manual={manual} />
        </QueryClientProvider>
      )
    );
  cleanup = () => {
    act(() => root.unmount());
    client.clear();
  };
  rerender();
  return { rerender, onSaved };
}

beforeEach(() => {
  vi.resetAllMocks();
  wire.database = "audio-captions.db";
  rememberDatabaseConnection({ databaseName: wire.database, connectionId: "original" });
});
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

it("空白音频笔记的字幕写入固定发起时的连接", async () => {
  wire.call.mockResolvedValue(captions);
  wire.save.mockImplementation(async () => {
    expect(currentCommandScope()).toMatchObject({
      databaseName: wire.database,
      connectionId: "original",
    });
    return saved;
  });
  const view = render();
  await act(async () => {
    await vi.waitFor(() =>
      expect(view.onSaved).toHaveBeenCalledWith({
        transcript: "captions",
        transcriptSegments: captions.segments,
        transcriptWordSegments: undefined,
      })
    );
  });
  expect(wire.save).toHaveBeenCalledWith(note.id, note.updateTime, captions);
});

it("同名库重连会取消旧字幕读取，迟到结果不能借用新连接写库", async () => {
  const pending: { signal: AbortSignal; finish(value: typeof captions): void }[] = [];
  wire.call.mockImplementation(
    (_request, signal) => new Promise(resolve => pending.push({ signal, finish: resolve }))
  );
  const view = render();
  await act(async () => {
    await vi.waitFor(() => expect(pending).toHaveLength(1));
  });
  act(() => updateDatabaseConnection({ databaseName: wire.database, connectionId: "replacement" }));
  await act(async () => {
    await vi.waitFor(() => expect(pending).toHaveLength(2));
  });
  expect(pending[0].signal.aborted).toBe(true);
  await act(async () => {
    pending[0].finish(captions);
    await Promise.resolve();
  });
  expect(wire.save).not.toHaveBeenCalled();
  expect(view.onSaved).not.toHaveBeenCalled();
});

it("字幕保存期间切换笔记不会把结果回填到新笔记", async () => {
  wire.call.mockResolvedValue(captions);
  let finish: ((value: AudioNote) => void) | undefined;
  wire.save.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const view = render();
  await act(async () => {
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  });
  view.rerender({ ...note, id: 2, metaInfo: { type: "local", filePath: "/other.m4a" } });
  await act(async () => {
    finish?.(saved);
    await Promise.resolve();
  });
  expect(view.onSaved).not.toHaveBeenCalled();
});

it("手动转录或导入的内容优先，中止仍在读取的平台字幕", async () => {
  let finish: ((value: typeof captions) => void) | undefined;
  let signal: AbortSignal | undefined;
  wire.call.mockImplementation((_request, scoped) => {
    signal = scoped;
    return new Promise(resolve => {
      finish = resolve;
    });
  });
  const view = render();
  await act(async () => {
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  });
  view.rerender(note, true);
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    finish?.(captions);
    await Promise.resolve();
  });
  expect(wire.save).not.toHaveBeenCalled();
  expect(view.onSaved).not.toHaveBeenCalled();
  view.rerender({ ...saved, transcript: "manual" }, false);
  expect(wire.call).toHaveBeenCalledTimes(1);
});

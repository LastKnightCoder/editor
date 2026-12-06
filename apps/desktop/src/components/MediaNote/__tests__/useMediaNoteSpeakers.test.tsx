import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMediaNoteSpeakers, type SpeakerRecord } from "../useMediaNoteSpeakers";
import type { LocalMediaSource } from "../localMedia";
import { invoke } from "@/electron";
import {
  getWindowDatabaseConnection,
  invokingCommandScope,
  rememberDatabaseConnection,
} from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { cancelSpeakerTask, speakerTaskKey } from "../speakerTasks";

const wire = vi.hoisted(() => ({ run: vi.fn(), invoke: vi.fn() }));
vi.mock("@/commands/speaker-diarization", () => ({
  getDiarizationStatus: async () => ({ installed: true, supported: true }),
  installDiarization: vi.fn(),
  runDiarization: wire.run,
}));
vi.mock("@/electron", () => ({
  invoke: wire.invoke,
  on: vi.fn(),
  off: vi.fn(),
  send: vi.fn(),
  platform: "darwin",
  isElectron: true,
}));

const segments = [
  { text: "甲", start: 0, end: 1000 },
  { text: "乙", start: 1000, end: 2000 },
];
const selection = {
  engine: "whisper",
  currentModel: "base",
  qwenModel: "1.7B",
  qwenDevice: "cpu",
  output: "subtitles",
  optimize: false,
  keepWords: true,
  diarize: true,
} as const;
let workflow: ReturnType<typeof useMediaNoteSpeakers<SpeakerRecord>>;
let root: Root;
let host: HTMLDivElement;
let rows: Map<string, SpeakerRecord>;
const applied = vi.fn();
function rowOf(database: string) {
  const row = rows.get(database);
  if (!row) throw new Error(`Missing test database ${database}`);
  return row;
}
function View({
  record,
  source = "/source.wav",
}: {
  record: SpeakerRecord;
  source?: LocalMediaSource;
}) {
  workflow = useMediaNoteSpeakers({
    media: "audio",
    record,
    onRecord: applied,
    getRecord: id => invoke("get-record", id),
    getLocalPath: async () => source,
    saveSegments: (current, next, speakers) => invoke("save-segments", current.id, next, speakers),
  });
  return null;
}
beforeEach(async () => {
  vi.clearAllMocks();
  rows = new Map([
    ["origin.db", { id: 7, speakers: { S1: "原名" }, transcriptSegments: segments }],
    ["other.db", { id: 7, speakers: { S1: "另一库" }, transcriptSegments: [] }],
  ]);
  rememberDatabaseConnection({ databaseName: "origin.db", connectionId: "origin-connection" });
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "origin.db" } },
  }));
  wire.invoke.mockImplementation(async (channel, _id, value, speakers) => {
    const database = (invokingCommandScope() ?? getWindowDatabaseConnection())?.databaseName;
    if (!database) throw new Error("Missing database context");
    const row = rowOf(database);
    if (channel === "get-record") return row;
    const next = {
      ...row,
      transcriptSegments: value,
      ...(speakers ? { speakers } : {}),
    };
    rows.set(database, next);
    return next;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<View record={rowOf("origin.db")} />));
});
afterEach(async () => {
  cancelSpeakerTask(speakerTaskKey("audio", "origin.db", "origin-connection", 7));
  await act(async () => root.unmount());
  host.remove();
});

it("关闭再打开同一条目共享进行中的分离，完成后刷新新页面", async () => {
  let finish!: (turns: object[]) => void;
  wire.run.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  let task!: Promise<void>;
  await act(async () => {
    task = workflow.identify("rerun");
  });
  await act(async () => root.render(null));
  await act(async () => root.render(<View record={rowOf("origin.db")} />));
  expect(workflow.diarizing).not.toBeNull();
  await act(async () => {
    await workflow.identify("rerun");
  });
  await act(async () => {
    finish([
      { startMs: 0, endMs: 1000, speaker: "a" },
      { startMs: 1000, endMs: 2000, speaker: "b" },
    ]);
    await task;
  });
  expect(rowOf("origin.db").transcriptSegments?.map(segment => segment.speakerId)).toEqual([
    "S1",
    "S2",
  ]);
  expect(applied).toHaveBeenLastCalledWith(rowOf("origin.db"));
  expect(workflow.diarizing).toBeNull();
});

it("新字幕作废手动分离后不再写回旧段落", async () => {
  let finish!: (turns: object[]) => void;
  wire.run.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  let task!: Promise<void>;
  await act(async () => {
    task = workflow.identify("rerun");
  });
  const imported = [{ start: 0, end: 9000, text: "新字幕" }];
  await act(async () => {
    cancelSpeakerTask(speakerTaskKey("audio", "origin.db", "origin-connection", 7));
    rows.set("origin.db", { ...rowOf("origin.db"), transcriptSegments: imported });
    root.render(<View record={rowOf("origin.db")} />);
    finish([{ startMs: 0, endMs: 1000, speaker: "a" }]);
    await task;
  });
  expect(rowOf("origin.db").transcriptSegments).toEqual(imported);
  expect(rowOf("origin.db").speakers).toEqual({ S1: "原名" });
});

it("重新区分只听出一人时原子清除已有归属和改名", async () => {
  const previous = {
    ...rowOf("origin.db"),
    transcriptSegments: [
      { ...segments[0], speakerId: "S1" },
      { ...segments[1], speakerId: "S2" },
    ],
  };
  rows.set("origin.db", previous);
  wire.run.mockResolvedValueOnce([{ startMs: 0, endMs: 2000, speaker: "a" }]);
  await act(async () => root.render(<View record={previous} />));
  await act(async () => workflow.identify("rerun"));
  expect(rowOf("origin.db").transcriptSegments).toEqual(segments);
  expect(rowOf("origin.db").speakers).toEqual({});
});

it("分离期间切到同编号的另一资料库仍只修改原库", async () => {
  let finish!: (turns: object[]) => void;
  wire.run.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  let task!: Promise<void>;
  await act(async () => {
    task = workflow.identify("rerun");
  });
  rememberDatabaseConnection({ databaseName: "other.db", connectionId: "other-connection" });
  await act(async () => {
    useSettingStore.setState(state => ({
      setting: { ...state.setting, database: { ...state.setting.database, active: "other.db" } },
    }));
    root.render(<View record={rowOf("other.db")} />);
  });
  await act(async () => {
    finish([
      { startMs: 0, endMs: 1000, speaker: "a" },
      { startMs: 1000, endMs: 2000, speaker: "b" },
    ]);
    await task;
  });
  expect((rowOf("origin.db").transcriptSegments ?? []).map(segment => segment.speakerId)).toEqual([
    "S1",
    "S2",
  ]);
  expect(rows.get("other.db")).toEqual({
    id: 7,
    speakers: { S1: "另一库" },
    transcriptSegments: [],
  });
  expect(applied).not.toHaveBeenCalled();
});

it("自动分离被字幕导入中止后不再改写说话人名字", async () => {
  let finish!: (turns: object[]) => void;
  wire.run.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const controller = new AbortController();
  let task!: Promise<unknown>;
  await act(async () => {
    task = workflow.refineSegments("/source.wav", segments, selection, controller.signal);
  });
  controller.abort();
  await act(async () => {
    finish([]);
    await task;
  });
  expect(rowOf("origin.db").speakers).toEqual({ S1: "原名" });
  expect(applied).not.toHaveBeenCalled();
});

it("手动说话人区分持有临时音频至原生处理结束，取消后不写回但仍释放", async () => {
  let released = false;
  const source = {
    localPath: "/temporary.mp3",
    mediaKind: "audio" as const,
    release: async () => {
      released = true;
    },
  };
  let finish!: (turns: object[]) => void;
  wire.run.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () => root.render(<View record={rowOf("origin.db")} source={source} />));
  let running!: Promise<void>;
  await act(async () => {
    running = workflow.identify("rerun");
  });
  expect(released).toBe(false);
  expect(wire.run).toHaveBeenCalledWith(source.localPath, undefined, expect.any(AbortSignal));
  await act(async () => {
    cancelSpeakerTask(speakerTaskKey("audio", "origin.db", "origin-connection", 7));
    finish([{ startMs: 0, endMs: 2000, speaker: "a" }]);
    await running;
  });
  expect(released).toBe(true);
  expect(rowOf("origin.db").transcriptSegments).toEqual(segments);
});

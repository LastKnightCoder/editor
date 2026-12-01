import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMediaNoteSpeakers, type SpeakerRecord } from "../useMediaNoteSpeakers";
import { invoke } from "@/electron";
import {
  getWindowDatabaseConnection,
  invokingCommandScope,
  rememberDatabaseConnection,
} from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";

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
function View({ record }: { record: SpeakerRecord }) {
  workflow = useMediaNoteSpeakers({
    record,
    onRecord: applied,
    getLocalPath: async () => "/source.wav",
    saveSegments: (current, next) => invoke("save-segments", current.id, next),
    saveNames: (id, names) => invoke("save-names", id, names),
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
  wire.invoke.mockImplementation(async (channel, _id, value) => {
    const database = (invokingCommandScope() ?? getWindowDatabaseConnection())?.databaseName;
    if (!database) throw new Error("Missing database context");
    const row = rowOf(database);
    const next = {
      ...row,
      ...(channel === "save-names" ? { speakers: value } : { transcriptSegments: value }),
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
  await act(async () => root.unmount());
  host.remove();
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

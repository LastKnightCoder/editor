import { beforeEach, expect, it, vi } from "vitest";
import {
  AUDIO_TOOL_TARGET,
  createGetVideoNoteTranscriptRangeTool,
  createVideoNoteSearchTool,
} from "../videoNoteSearchTool";

const wire = vi.hoisted(() => ({ load: vi.fn(), search: vi.fn() }));
vi.mock("@/commands/audio-notes", () => ({ getAudioNoteById: wire.load }));
vi.mock("@/commands/video-notes", () => ({ getVideoNoteById: wire.load }));
vi.mock("@/commands/video-note-index", () => ({
  searchAudioNoteContent: wire.search,
  searchVideoNoteContent: wire.search,
}));

beforeEach(() => {
  wire.load.mockResolvedValue({
    speakers: { S2: "张三" },
    transcriptSegments: [
      { start: 0, end: 900, text: "问题", speakerId: "S1" },
      { start: 1000, end: 2200, text: "同意预算", speakerId: "S2" },
      { start: 2300, end: 3000, text: "下一项", speakerId: "S1" },
    ],
  });
  wire.search.mockResolvedValue([{ start: 1000, end: 2200, text: "同意预算", score: 1 }]);
});

it("按时间读取和搜索命中都携带原说话人归属及人工名字", async () => {
  const range = await createGetVideoNoteTranscriptRangeTool(7, AUDIO_TOOL_TARGET).executor({
    startTime: 1100,
    endTime: 2000,
  });
  if (!range || typeof range !== "object") throw new Error("Expected transcript tool result");
  expect(JSON.parse(range.content as string).segments).toEqual([
    expect.objectContaining({ text: "同意预算", speakerId: "S2", speakerName: "张三" }),
  ]);
  const search = await createVideoNoteSearchTool(7, "library.db", AUDIO_TOOL_TARGET).executor({
    query: "预算",
  });
  if (!search || typeof search !== "object") throw new Error("Expected transcript search result");
  expect(JSON.parse(search.content as string).results[0].segments).toEqual([
    expect.objectContaining({ text: "同意预算", speakerId: "S2", speakerName: "张三" }),
  ]);
});

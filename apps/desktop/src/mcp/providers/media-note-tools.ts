import { getAudioNoteById, updateAudioNoteItem } from "@/commands/audio-notes";
import { searchAudioNoteContent, searchVideoNoteContent } from "@/commands/video-note-index";
import { updateVideoNoteItem } from "@/commands/video-note-item";
import { getVideoNoteById } from "@/commands/video-notes";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type { ToolDefinition, ToolExecutionContext, TranscriptSegment } from "@/types";
import type { MCPProviderDefinition } from "./types";

type MediaKind = "video" | "audio";

const resolveDatabaseName = (context?: ToolExecutionContext): string =>
  context?.databaseName || useSettingStore.getState().setting.database.active;

const isActiveDatabase = (name: string): boolean => {
  const active = useSettingStore.getState().setting.database.active;
  return active.replace(/\.db$/, "") === name.replace(/\.db$/, "");
};

const parsePositiveInt = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseNonNegativeNumber = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const parseLimit = (value: unknown, fallback: number, max: number): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
};

const formatMs = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

const parseMedia = (value: unknown): MediaKind | null =>
  value === "video" || value === "audio" ? value : null;

const loadMediaNote = async (
  media: MediaKind,
  noteId: number,
  context?: ToolExecutionContext
): Promise<{
  transcriptSegments?: TranscriptSegment[];
  speakers?: Record<string, string>;
} | null> => {
  if (media === "audio") {
    return bindDatabaseCommands({ getAudioNoteById }, context).getAudioNoteById(noteId);
  }
  return bindDatabaseCommands({ getVideoNoteById }, context).getVideoNoteById(noteId);
};

const searchMediaIndex = (
  media: MediaKind,
  params: { videoNoteId: number; mainDbName: string; query: string; limit: number }
) => (media === "audio" ? searchAudioNoteContent(params) : searchVideoNoteContent(params));

const createTools = (): ToolDefinition[] => [
  {
    name: "search_media_transcript",
    risk: "read",
    description:
      "按语义与关键词检索指定视频笔记或音频笔记的转录索引，返回最相关时间片段与说话人信息。",
    parameters: {
      type: "object",
      properties: {
        media: {
          type: "string",
          enum: ["video", "audio"],
          description: "媒体类型：video（视频笔记）或 audio（音频笔记）。",
        },
        noteId: {
          type: "integer",
          description: "视频笔记或音频笔记的数字 ID。",
        },
        query: {
          type: "string",
          description: "搜索关键词或问题。",
        },
        limit: {
          type: "integer",
          description: "返回条数，默认 5，最大 10。",
        },
      },
      required: ["media", "noteId", "query"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const media = parseMedia(args.media);
      const noteId = parsePositiveInt(args.noteId);
      const query = String(args.query ?? "").trim();
      const limit = parseLimit(args.limit, 5, 10);
      if (!media || !noteId) {
        return {
          content: JSON.stringify({
            success: false,
            error: "media 必须为 video/audio 且 noteId 必须为正整数",
            results: [],
          }),
        };
      }
      if (!query) {
        return {
          content: JSON.stringify({ success: false, error: "query 不能为空", results: [] }),
        };
      }
      const mainDbName = resolveDatabaseName(context);
      const [results, note] = await Promise.all([
        searchMediaIndex(media, { videoNoteId: noteId, mainDbName, query, limit }),
        loadMediaNote(media, noteId, context),
      ]);
      return {
        content: JSON.stringify({
          success: true,
          media,
          noteId,
          message: `找到 ${results.length} 条相关片段`,
          results: results.map(item => ({
            start: item.start,
            end: item.end,
            startTime: formatMs(item.start),
            endTime: formatMs(item.end),
            text: item.text,
            segments: note?.transcriptSegments
              ?.filter(
                segment =>
                  segment.speakerId && segment.end >= item.start && segment.start <= item.end
              )
              .map(segment => ({
                ...segment,
                speakerName: note.speakers?.[segment.speakerId ?? ""] || segment.speakerId,
              })),
            score: item.score,
            rrfScore: item.rrfScore,
          })),
        }),
      };
    },
  },
  {
    name: "read_media_transcript_range",
    risk: "read",
    description:
      "按时间范围（毫秒）读取指定视频或音频笔记的一整段转录内容，支持向前或向后扩展若干秒上下文。",
    parameters: {
      type: "object",
      properties: {
        media: {
          type: "string",
          enum: ["video", "audio"],
          description: "媒体类型：video（视频笔记）或 audio（音频笔记）。",
        },
        noteId: {
          type: "integer",
          description: "视频笔记或音频笔记的数字 ID。",
        },
        startTime: {
          type: "number",
          description: "起始时间（毫秒）。通常直接使用搜索命中结果的 start。",
        },
        endTime: {
          type: "number",
          description: "结束时间（毫秒）。通常直接使用搜索命中结果的 end。",
        },
        paddingSeconds: {
          type: "number",
          description: "可选，前后各扩展的秒数（快捷参数，默认 0）。",
        },
        expandBeforeSeconds: {
          type: "number",
          description: "可选，向前扩展秒数，默认取 paddingSeconds。",
        },
        expandAfterSeconds: {
          type: "number",
          description: "可选，向后扩展秒数，默认取 paddingSeconds。",
        },
        maxSegments: {
          type: "integer",
          description: "可选，最大返回片段数，默认 200，最大 500。",
        },
      },
      required: ["media", "noteId", "startTime", "endTime"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const media = parseMedia(args.media);
      const noteId = parsePositiveInt(args.noteId);
      const startTime = parseNonNegativeNumber(args.startTime);
      const endTime = parseNonNegativeNumber(args.endTime);
      const paddingSeconds = parseNonNegativeNumber(args.paddingSeconds) ?? 0;
      const expandBeforeSeconds =
        parseNonNegativeNumber(args.expandBeforeSeconds) ?? paddingSeconds;
      const expandAfterSeconds = parseNonNegativeNumber(args.expandAfterSeconds) ?? paddingSeconds;
      const maxSegments = parseLimit(args.maxSegments, 200, 500);
      const noun = media === "audio" ? "音频" : "视频";

      if (!media || !noteId) {
        return {
          content: JSON.stringify({
            success: false,
            error: "media 必须为 video/audio 且 noteId 必须为正整数",
          }),
        };
      }
      if (startTime === null || endTime === null || startTime > endTime) {
        return {
          content: JSON.stringify({
            success: false,
            error: "startTime 和 endTime 必须是合法的非负毫秒范围",
          }),
        };
      }

      const note = await loadMediaNote(media, noteId, context);
      if (!note) {
        return {
          content: JSON.stringify({ success: false, error: `${noun}笔记 ${noteId} 不存在` }),
        };
      }
      if (!note.transcriptSegments || note.transcriptSegments.length === 0) {
        return {
          content: JSON.stringify({ success: false, error: `该${noun}笔记没有转录片段` }),
        };
      }

      const lastSegment = note.transcriptSegments[note.transcriptSegments.length - 1];
      const rangeStart = Math.max(0, startTime - expandBeforeSeconds * 1000);
      const rangeEnd = Math.min(lastSegment.end, endTime + expandAfterSeconds * 1000);
      if (rangeStart > rangeEnd) {
        return {
          content: JSON.stringify({
            success: false,
            media,
            noteId,
            error: "请求时间范围与转录范围没有交集",
          }),
        };
      }

      let matched = note.transcriptSegments.filter(
        segment => segment.end >= rangeStart && segment.start <= rangeEnd
      );
      const truncated = matched.length > maxSegments;
      if (truncated) matched = matched.slice(0, maxSegments);

      return {
        content: JSON.stringify({
          success: true,
          media,
          noteId,
          requestedRange: {
            start: startTime,
            end: endTime,
            startTime: formatMs(startTime),
            endTime: formatMs(endTime),
          },
          range: {
            start: rangeStart,
            end: rangeEnd,
            startTime: formatMs(rangeStart),
            endTime: formatMs(rangeEnd),
          },
          expansion: {
            beforeSeconds: expandBeforeSeconds,
            afterSeconds: expandAfterSeconds,
          },
          returnedSegments: matched.length,
          truncated,
          transcript: matched
            .map(segment =>
              segment.speakerId
                ? `${note.speakers?.[segment.speakerId] || segment.speakerId}: ${segment.text}`
                : segment.text
            )
            .join(" "),
          segments: matched.map(segment => ({
            text: segment.text,
            start: segment.start,
            end: segment.end,
            startTime: formatMs(segment.start),
            endTime: formatMs(segment.end),
            ...(segment.speakerId
              ? {
                  speakerId: segment.speakerId,
                  speakerName: note.speakers?.[segment.speakerId] || segment.speakerId,
                }
              : {}),
          })),
        }),
      };
    },
  },
  {
    name: "update_media_note_item_title",
    displayName: "修改音视频笔记标题",
    risk: "write",
    description:
      "修改已有视频笔记项（video_note_item）或音频笔记项（audio_note_entries）的标题，同时同步更新共用同一正文的文章、项目文档及已打开的协作会话。" +
      "noteItemId 是笔记项实体 ID（video_note_item.id 或 audio_note_entries.id），不是视频/音频主记录 noteId，也不是正文 contentId，可用只读 sql_query 查询对应表取得。",
    parameters: {
      type: "object",
      properties: {
        media: {
          type: "string",
          enum: ["video", "audio"],
          description: "媒体类型：video（视频笔记项）或 audio（音频笔记项）。",
        },
        noteItemId: {
          type: "integer",
          minimum: 1,
          description:
            "笔记项实体 ID（video_note_item.id 或 audio_note_entries.id），不是视频/音频主记录 noteId，也不是 contentId。",
        },
        title: {
          type: "string",
          minLength: 1,
          description: "新的笔记标题（非空文本）。",
        },
      },
      required: ["media", "noteItemId", "title"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
      const media = parseMedia(args.media);
      if (!media) throw new Error("media 必须为 video 或 audio");
      const noteItemId = parsePositiveInt(args.noteItemId);
      if (!noteItemId) throw new Error("noteItemId 必须是正整数笔记项 ID");
      if (typeof args.title !== "string" || !args.title.trim()) {
        throw new Error("title 必须是有效非空文本");
      }
      const nextTitle = args.title.trim();
      const commands = bindDatabaseCommands({ updateVideoNoteItem, updateAudioNoteItem }, context);
      const updated =
        media === "audio"
          ? await commands.updateAudioNoteItem({ id: noteItemId, title: nextTitle })
          : await commands.updateVideoNoteItem({ id: noteItemId, title: nextTitle });
      if (isActiveDatabase(context.databaseName)) {
        for (const key of ["articles", "projects", "media-notes"]) {
          void queryClient.invalidateQueries({ queryKey: [key] });
        }
      }
      return {
        content: JSON.stringify({
          success: true,
          media,
          noteItemId: updated.id,
          noteId: "videoNoteId" in updated ? updated.videoNoteId : updated.audioNoteId,
          contentId: updated.contentId,
          title: updated.title,
        }),
      };
    },
  },
];

export const mediaNoteToolsProvider: MCPProviderDefinition = {
  id: "media-note-tools",
  name: "音视频笔记工具",
  description:
    "检索视频笔记与音频笔记的转录文本、按时间范围读取完整上下文，并修改音视频笔记项标题。",
  defaultEnabled: true,
  tools: createTools,
};

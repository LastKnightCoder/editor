import dayjs from "dayjs";
import {
  createDiaryMoment,
  deleteDiarySegment,
  deleteDiaryTagSetting,
  getAllDiarySegmentsFlat,
  getAllDiaryTagSettings,
  getDiaryMoment,
  updateDiarySegment,
  upsertDiaryTagSetting,
} from "@/commands/diary";
import { nextTagColor, normalizeDay, plainText } from "@/features/diary/model";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import type { ToolDefinition, ToolExecutionContext, ToolParameterSchema } from "@/types";
import type { MCPProviderDefinition } from "./types";

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const diaryCommands = {
  createDiaryMoment,
  deleteDiarySegment,
  deleteDiaryTagSetting,
  getAllDiarySegmentsFlat,
  getAllDiaryTagSettings,
  getDiaryMoment,
  updateDiarySegment,
  upsertDiaryTagSetting,
};

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const isActiveDatabase = (databaseName: string) =>
  normalizeDb(useSettingStore.getState().setting.database.active) === normalizeDb(databaseName);

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

const parseIsoDay = (value: unknown, fallback?: string): string | null => {
  if (value === undefined || value === null || value === "") return fallback ?? null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!ISO_DAY_RE.test(trimmed)) return null;
  const parsed = dayjs(trimmed);
  if (!parsed.isValid() || parsed.format("YYYY-MM-DD") !== trimmed) return null;
  return trimmed;
};

const parseTags = (value: unknown): string[] => {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
  ) {
    throw new Error("tags 必须是非空标签字符串数组");
  }
  return [...new Set(value.map(tag => tag.trim()))];
};

async function ensureDiaryTagsExist(commands: typeof diaryCommands, tags: string[]): Promise<void> {
  if (tags.length === 0) return;
  const existing = await commands.getAllDiaryTagSettings();
  const known = new Set(existing.map(item => item.name));
  let count = existing.length;
  for (const name of tags) {
    if (known.has(name)) continue;
    const color = nextTagColor(count);
    const sort = count;
    count += 1;
    known.add(name);
    await commands.upsertDiaryTagSetting({ name, color, sort });
  }
}

const requireDatabase = (context?: ToolExecutionContext): string => {
  if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
  return context.databaseName;
};

const createTools = (): ToolDefinition[] => [
  {
    name: "query_diary",
    displayName: "查询日记与标签",
    risk: "read",
    description:
      "按日期范围、标签或关键字查询日记碎碎念列表与标签库，返回 segmentId、diaryId、contentId、归属日、标签与纯文本正文。",
    parameters: {
      type: "object",
      properties: {
        startDate: {
          type: "string",
          description: "可选起始日期，格式 YYYY-MM-DD（含当日）。",
        },
        endDate: {
          type: "string",
          description: "可选结束日期，格式 YYYY-MM-DD（含当日）。",
        },
        tag: {
          type: "string",
          description: "可选，按单个标签名精确筛选。",
        },
        keyword: {
          type: "string",
          description: "可选，按正文子串筛选（不区分大小写）。",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "返回条数上限，默认 30，最大 100。",
        },
        includeTags: {
          type: "boolean",
          description: "是否附带全部日记标签配置，默认 true。",
        },
      } as Record<string, ToolParameterSchema>,
      required: [],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const startDate = parseIsoDay(args.startDate);
      const endDate = parseIsoDay(args.endDate);
      if (args.startDate !== undefined && !startDate) {
        return {
          content: JSON.stringify({ success: false, error: "startDate 必须是合法的 YYYY-MM-DD" }),
          isParameterError: true,
        };
      }
      if (args.endDate !== undefined && !endDate) {
        return {
          content: JSON.stringify({ success: false, error: "endDate 必须是合法的 YYYY-MM-DD" }),
          isParameterError: true,
        };
      }
      if (startDate && endDate && startDate > endDate) {
        return {
          content: JSON.stringify({ success: false, error: "startDate 不能晚于 endDate" }),
          isParameterError: true,
        };
      }
      const tagFilter = typeof args.tag === "string" ? args.tag.trim() : "";
      const keyword = typeof args.keyword === "string" ? args.keyword.trim().toLowerCase() : "";
      const rawLimit = typeof args.limit === "number" ? Math.floor(args.limit) : 30;
      const limit = Math.min(Math.max(rawLimit, 1), 100);
      const includeTags = args.includeTags !== false;

      const commands = bindDatabaseCommands(diaryCommands, context);
      const [segments, tagSettings] = await Promise.all([
        commands.getAllDiarySegmentsFlat(),
        includeTags ? commands.getAllDiaryTagSettings() : Promise.resolve(undefined),
      ]);

      const filtered = segments
        .map(item => ({
          segmentId: item.id,
          diaryId: item.diaryId,
          contentId: item.contentId,
          date: normalizeDay(item.entryDate, item.createTime),
          tags: item.tags,
          wordCount: item.wordCount,
          createTime: item.createTime,
          updateTime: item.updateTime,
          text: plainText(item.content),
        }))
        .filter(item => {
          if (startDate && item.date < startDate) return false;
          if (endDate && item.date > endDate) return false;
          if (tagFilter && !item.tags.includes(tagFilter)) return false;
          if (keyword && !item.text.toLowerCase().includes(keyword)) return false;
          return true;
        })
        .sort((a, b) =>
          a.date !== b.date ? b.date.localeCompare(a.date) : b.createTime - a.createTime
        );

      return {
        content: JSON.stringify({
          success: true,
          databaseName,
          total: filtered.length,
          moments: filtered.slice(0, limit),
          ...(tagSettings
            ? {
                tags: tagSettings.map(t => ({ name: t.name, color: t.color, sort: t.sort })),
              }
            : {}),
        }),
      };
    },
  },
  {
    name: "create_diary_moment",
    displayName: "新建日记碎碎念",
    risk: "write",
    description:
      "在今天或指定日期发布一条日记碎碎念（支持 Markdown 正文与标签），返回 segmentId、diaryId 和 contentId。新标签会自动加入日记标签库。",
    parameters: {
      type: "object",
      properties: {
        markdown: {
          type: "string",
          minLength: 1,
          description: "日记正文（Markdown 格式，不能为空）。",
        },
        date: {
          type: "string",
          description: "可选归属日期，格式 YYYY-MM-DD，省略默认今天。",
        },
        tags: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "可选标签名称列表。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["markdown"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      if (typeof args.markdown !== "string" || !args.markdown.trim()) {
        return {
          content: JSON.stringify({ success: false, error: "markdown 正文不能为空" }),
          isParameterError: true,
        };
      }
      const date = parseIsoDay(args.date, dayjs().format("YYYY-MM-DD"));
      if (!date) {
        return {
          content: JSON.stringify({ success: false, error: "date 必须是合法的 YYYY-MM-DD" }),
          isParameterError: true,
        };
      }
      let tags: string[];
      try {
        tags = parseTags(args.tags);
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
          isParameterError: true,
        };
      }

      const commands = bindDatabaseCommands(diaryCommands, context);
      const { prepareContentMarkdown } = await import("@/services/editorKit");
      const parsed = await (await prepareContentMarkdown({})).importDocument(args.markdown);
      await ensureDiaryTagsExist(commands, tags);
      const created = await commands.createDiaryMoment({
        date,
        content: parsed.content,
        contracts: parsed.contracts,
        tags,
      });
      if (isActiveDatabase(databaseName)) {
        void queryClient.invalidateQueries({ queryKey: ["home"] });
      }
      return {
        content: JSON.stringify({
          success: true,
          segmentId: created.id,
          diaryId: created.diaryId,
          contentId: created.contentId,
          date: normalizeDay(created.entryDate, created.createTime),
          tags: created.tags,
        }),
      };
    },
  },
  {
    name: "manage_diary_segment",
    displayName: "管理日记片段与标签",
    risk: "write",
    description:
      "修改已有日记片段的标签（set_tags）、删除指定日记片段（delete）或全局清理某个日记标签（delete_tag）。修改日记正文请用返回或查到的 contentId 调用内容编辑工具。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["set_tags", "delete", "delete_tag"],
          description:
            "操作类型：set_tags 整体替换片段标签；delete 删除片段；delete_tag 全局清理标签。",
        },
        segmentId: {
          type: "integer",
          minimum: 1,
          description: "action 为 set_tags 或 delete 时必填，日记片段 ID。",
        },
        tags: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "action=set_tags 时必填，更新后的完整标签列表（传 [] 清空）。",
        },
        tagName: {
          type: "string",
          minLength: 1,
          description: "action=delete_tag 时必填，要全局清理的标签名。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(diaryCommands, context);

      if (action === "set_tags") {
        const segmentId = parsePositiveInt(args.segmentId);
        if (!segmentId || !Array.isArray(args.tags)) {
          return {
            content: JSON.stringify({
              success: false,
              error: "set_tags 必须提供正整数 segmentId 与 tags 数组",
            }),
            isParameterError: true,
          };
        }
        let tags: string[];
        try {
          tags = parseTags(args.tags);
        } catch (error) {
          return {
            content: JSON.stringify({
              success: false,
              error: error instanceof Error ? error.message : String(error),
            }),
            isParameterError: true,
          };
        }
        const existing = await commands.getDiaryMoment(segmentId);
        if (!existing) {
          return {
            content: JSON.stringify({
              success: false,
              error: `日记片段 ${segmentId} 不存在或已删除`,
            }),
          };
        }
        await ensureDiaryTagsExist(commands, tags);
        const updated = await commands.updateDiarySegment({ segmentId, tags });
        if (!updated) {
          return {
            content: JSON.stringify({ success: false, error: `日记片段 ${segmentId} 更新失败` }),
          };
        }
        return {
          content: JSON.stringify({
            success: true,
            action,
            segmentId: updated.id,
            contentId: updated.contentId,
            tags: updated.tags,
          }),
        };
      }

      if (action === "delete") {
        const segmentId = parsePositiveInt(args.segmentId);
        if (!segmentId) {
          return {
            content: JSON.stringify({ success: false, error: "delete 必须提供正整数 segmentId" }),
            isParameterError: true,
          };
        }
        const deleted = await commands.deleteDiarySegment(segmentId);
        if (!deleted) {
          return {
            content: JSON.stringify({
              success: false,
              error: `日记片段 ${segmentId} 不存在或已删除`,
            }),
          };
        }
        if (isActiveDatabase(databaseName)) {
          void queryClient.invalidateQueries({ queryKey: ["home"] });
        }
        return {
          content: JSON.stringify({ success: true, action, segmentId, deleted: true }),
        };
      }

      if (action === "delete_tag") {
        const tagName = typeof args.tagName === "string" ? args.tagName.trim() : "";
        if (!tagName) {
          return {
            content: JSON.stringify({ success: false, error: "delete_tag 必须提供非空 tagName" }),
            isParameterError: true,
          };
        }
        const affected = await commands.deleteDiaryTagSetting(tagName);
        return {
          content: JSON.stringify({ success: true, action, tagName, affected }),
        };
      }

      return {
        content: JSON.stringify({ success: false, error: `不支持的 action：${action}` }),
        isParameterError: true,
      };
    },
  },
];

export const diaryToolsProvider: MCPProviderDefinition = {
  id: "diary-tools",
  name: "日记工具",
  description: "查询、新建、删除日记碎碎念，以及管理日记片段标签。",
  defaultEnabled: true,
  tools: createTools,
};

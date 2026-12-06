import {
  createWhiteboard,
  deleteWhiteboard,
  getAllWhiteboards,
  getWhiteboardById,
  updateWhiteboardMeta,
} from "@/commands/white-board";
import { queryClient } from "@/queryClient";
import { bindDatabaseCommands } from "@/services/command-context";
import { WHITEBOARD_AGENT_TOOL_SPECS } from "@/services/whiteboard-documents/agent-tools";
import { executeWhiteboardTool } from "@/services/whiteboard-documents/agent-scope";
import useSettingStore from "@/stores/useSettingStore";
import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolParameterSchema,
  Whiteboard,
} from "@/types";
import { WHITEBOARD_DOCUMENT_VERSION } from "@tau/whiteboard";
import type { MCPProviderDefinition } from "./types";

const wbCommands = {
  getAllWhiteboards,
  getWhiteboardById,
  createWhiteboard,
  updateWhiteboardMeta,
  deleteWhiteboard,
};

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const isActiveDatabase = (databaseName: string) =>
  normalizeDb(useSettingStore.getState().setting.database.active) === normalizeDb(databaseName);

const requireDatabase = (context?: ToolExecutionContext): string => {
  if (!context?.databaseName) throw new Error("工具缺少数据库身份，请重新发起操作");
  return context.databaseName;
};

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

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

const emptyPage = (name: string) => ({
  name,
  data: {
    children: [],
    viewPort: { zoom: 1, minX: 0, minY: 0, width: 0, height: 0 },
    selection: { selectArea: null, selectedElements: [] },
    presentationSequences: [],
    version: WHITEBOARD_DOCUMENT_VERSION,
  },
});

const summarizeBoard = (board: Whiteboard) => ({
  whiteboardId: board.id,
  documentId: board.documentId ?? null,
  title: board.title,
  description: board.description,
  tags: board.tags ?? [],
  activePageId: board.activeWhiteboardContentId ?? null,
  pageCount: board.whiteboardContentList?.length ?? board.whiteboardContentIds?.length ?? 0,
  pages: (board.whiteboardContentList ?? []).map(page => ({
    id: page.id,
    name: page.name,
  })),
  updateTime: board.updateTime,
});

const containerTools = (): ToolDefinition[] => [
  {
    name: "list_whiteboards",
    displayName: "列出白板",
    risk: "read",
    description: "列出当前资料库的白板及各页名称摘要（不含原始画布元素），支持按关键字与标签筛选。",
    parameters: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "可选，按白板标题或简介子串筛选。" },
        tag: { type: "string", description: "可选，按标签精确筛选。" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "返回条数上限，默认 50，最大 100。",
        },
      } as Record<string, ToolParameterSchema>,
      required: [],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      requireDatabase(context);
      const keyword = typeof args.keyword === "string" ? args.keyword.trim().toLowerCase() : "";
      const tag = typeof args.tag === "string" ? args.tag.trim() : "";
      const limit = Math.min(
        Math.max(typeof args.limit === "number" ? Math.floor(args.limit) : 50, 1),
        100
      );
      const boards = await bindDatabaseCommands(wbCommands, context).getAllWhiteboards();
      const filtered = boards
        .filter(board => {
          if (tag && !(board.tags ?? []).includes(tag)) return false;
          if (
            keyword &&
            !board.title.toLowerCase().includes(keyword) &&
            !(board.description ?? "").toLowerCase().includes(keyword)
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.updateTime - a.updateTime);
      return {
        content: JSON.stringify({
          success: true,
          total: filtered.length,
          whiteboards: filtered.slice(0, limit).map(summarizeBoard),
        }),
      };
    },
  },
  {
    name: "manage_whiteboard",
    displayName: "管理白板实体",
    risk: "write",
    description:
      "新建白板（可指定初始多页名称、简介与标签）、修改白板简介/标签或删除白板。新建后可调用 open_app_target(targetType='whiteboard', id=whiteboardId) 打开白板再编辑画布或思维导图。已有新版白板的改标题和增删页需在画布内操作。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "update_meta", "delete"],
          description: "操作类型：create 新建白板；update_meta 改简介/标签；delete 删除白板。",
        },
        whiteboardId: {
          type: "integer",
          minimum: 1,
          description: "action 为 update_meta 或 delete 时必填的白板 ID。",
        },
        title: {
          type: "string",
          minLength: 1,
          description: "action=create 时必填的白板标题。",
        },
        description: {
          type: "string",
          description: "白板简介（create / update_meta 可选）。",
        },
        tags: {
          type: "array",
          items: { type: "string", minLength: 1 },
          description: "白板标签列表（create / update_meta 可选，update_meta 整体替换）。",
        },
        pages: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          maxItems: 20,
          description: "action=create 时可选，初始多页名称列表，省略默认创建单页。",
        },
      } as Record<string, ToolParameterSchema>,
      required: ["action"],
      additionalProperties: false,
    },
    executor: async (args, context) => {
      const databaseName = requireDatabase(context);
      const action = String(args.action ?? "");
      const commands = bindDatabaseCommands(wbCommands, context);

      try {
        if (action === "create") {
          const title = typeof args.title === "string" ? args.title.trim() : "";
          if (!title) {
            return {
              content: JSON.stringify({ success: false, error: "create 必须提供非空 title" }),
              isParameterError: true,
            };
          }
          const description = typeof args.description === "string" ? args.description.trim() : "";
          const tags = parseTags(args.tags);
          let pageNames = [title];
          if (args.pages !== undefined) {
            if (
              !Array.isArray(args.pages) ||
              args.pages.length === 0 ||
              args.pages.length > 20 ||
              !args.pages.every(p => typeof p === "string" && p.trim().length > 0)
            ) {
              return {
                content: JSON.stringify({
                  success: false,
                  error: "pages 必须是 1–20 个非空页名字符串数组",
                }),
                isParameterError: true,
              };
            }
            pageNames = args.pages.map(p => (p as string).trim());
          }
          const created = await commands.createWhiteboard({
            title,
            description,
            tags,
            snapshot: "",
            whiteboardContentList: pageNames.map(emptyPage),
          });
          if (isActiveDatabase(databaseName)) {
            void queryClient.invalidateQueries({ queryKey: ["whiteboards", "list"] });
          }
          return {
            content: JSON.stringify({
              success: true,
              action,
              whiteboard: summarizeBoard(created),
            }),
          };
        }

        if (action === "update_meta") {
          const whiteboardId = parsePositiveInt(args.whiteboardId);
          if (!whiteboardId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "update_meta 必须提供正整数 whiteboardId",
              }),
              isParameterError: true,
            };
          }
          const current = await commands.getWhiteboardById(whiteboardId, "preview");
          if (!current) {
            return {
              content: JSON.stringify({
                success: false,
                error: `白板 ${whiteboardId} 不存在或已删除`,
              }),
            };
          }
          const nextTitle =
            typeof args.title === "string" && args.title.trim() ? args.title.trim() : undefined;
          if (nextTitle !== undefined && nextTitle !== current.title && current.documentId) {
            return {
              content: JSON.stringify({
                success: false,
                error:
                  "新版白板的标题归文档会话维护，离线 update_meta 仅支持修改 description 与 tags。",
              }),
              isParameterError: true,
            };
          }
          const patch: Partial<Pick<Whiteboard, "title" | "description" | "tags">> = {};
          if (nextTitle !== undefined) patch.title = nextTitle;
          if (typeof args.description === "string") patch.description = args.description.trim();
          if (args.tags !== undefined) patch.tags = parseTags(args.tags);
          if (Object.keys(patch).length === 0) {
            return {
              content: JSON.stringify({
                success: false,
                error: "update_meta 至少需提供 description 或 tags 中的一项",
              }),
              isParameterError: true,
            };
          }
          const updated = await commands.updateWhiteboardMeta(whiteboardId, patch);
          if (isActiveDatabase(databaseName)) {
            void queryClient.invalidateQueries({ queryKey: ["whiteboards"] });
          }
          return {
            content: JSON.stringify({
              success: true,
              action,
              whiteboard: summarizeBoard(updated),
            }),
          };
        }

        if (action === "delete") {
          const whiteboardId = parsePositiveInt(args.whiteboardId);
          if (!whiteboardId) {
            return {
              content: JSON.stringify({
                success: false,
                error: "delete 必须提供正整数 whiteboardId",
              }),
              isParameterError: true,
            };
          }
          await commands.deleteWhiteboard(whiteboardId);
          if (isActiveDatabase(databaseName)) {
            void queryClient.invalidateQueries({ queryKey: ["whiteboards"] });
          }
          return {
            content: JSON.stringify({ success: true, action, whiteboardId, deleted: true }),
          };
        }

        return {
          content: JSON.stringify({ success: false, error: `不支持的 action：${action}` }),
          isParameterError: true,
        };
      } catch (error) {
        return {
          content: JSON.stringify({
            success: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  },
];

export const whiteboardToolsProvider: MCPProviderDefinition = {
  id: "whiteboard-tools",
  name: "白板与思维导图工具",
  description:
    "列出、新建、修改元信息与删除白板，并读取编辑当前打开的白板元素与原生思维导图；操作画布前先调用 get_whiteboard_context 获取目标句柄。",
  defaultEnabled: true,
  tools: () => [
    ...containerTools(),
    ...WHITEBOARD_AGENT_TOOL_SPECS.map(spec => ({
      ...spec,
      executor: (args: Record<string, unknown>, context?: ToolExecutionContext) =>
        executeWhiteboardTool(spec.name, args, context),
    })),
  ],
};

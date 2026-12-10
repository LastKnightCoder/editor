import type { ToolExecutionContext, ToolParameterSchema } from "@/types";
import { getVersions } from "@/commands/extra";
import { getDatabaseItem, listDatabaseItems } from "@/commands/database-item";
import { getPdfById } from "@/commands/pdf";
import { getEbookById } from "@/commands/ebook";
import { getProjectById, getProjectItemByRef } from "@/commands/project";
import { getVibeLearningProject } from "@/commands/vibe-learning-project";
import { getWhiteboardById } from "@/commands/white-board";
import type { SettingsSectionKey } from "@/features/settings/sections";
import { useSettingsStore } from "@/app/settingsStore";
import { collectAppContext } from "@/services/app-context";
import { bindDatabaseCommands } from "@/services/command-context";
import { openEntity } from "@/services/open-content";
import { readPluginPageContext } from "@/services/plugin-page-context";
import {
  buildInlineEditorContextFromSnapshot,
  getActiveEditingSession,
} from "@/services/content-editing";
import { getPageNavigation, openPage } from "@/services/page-navigation";
import { waitForActiveWhiteboardHost } from "@/services/whiteboard-documents/agent-scope";
import { current as currentPageEntry } from "@/page/core/stackMachine";
import { getPageMeta } from "@/page/core/pageMeta";
import useSettingStore from "@/stores/useSettingStore";
import type { EntityLocation } from "@/entity/locate";
import type { EntityRefKind } from "@/entity/ref";
import type { MCPProviderDefinition } from "./types";

const TOP_LEVEL_PAGE_KEYS = [
  "home",
  "schedule",
  "todos",
  "diary",
  "pomodoro",
  "cards",
  "articles",
  "projects",
  "whiteboard",
  "databases",
  "vibe-learning",
  "pdfs",
  "walk",
  "review",
  "chat",
  "skills",
  "mcp",
  "collaboration",
  "public-share",
  "publish",
  "plugins",
  "knowledge-map",
] as const;

const SETTINGS_SECTION_KEYS: readonly SettingsSectionKey[] = [
  "appearance",
  "features",
  "shortcuts",
  "sync",
  "imageBed",
  "cache",
  "transfer",
  "browserExtension",
  "llm",
  "embedding",
  "imageGeneration",
  "voice",
  "app",
];

const ENTITY_KINDS: readonly EntityRefKind[] = [
  "card",
  "article",
  "project-item",
  "diary-moment",
  "plugin-entity",
];

const normalizeDb = (name?: string) => (name ?? "").replace(/\.db$/, "");

const parsePositiveInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

const parseLocation = (args: Record<string, unknown>): EntityLocation | undefined => {
  if (typeof args.taskId === "string" && args.taskId.trim()) {
    return { taskId: args.taskId.trim() };
  }
  if (typeof args.block === "number" && Number.isSafeInteger(args.block) && args.block >= 0) {
    return { block: args.block };
  }
  return undefined;
};

const assertActiveDatabaseForUi = (context?: ToolExecutionContext) => {
  if (!context?.databaseName) return;
  const active = useSettingStore.getState().setting.database.active;
  if (active && normalizeDb(active) !== normalizeDb(context.databaseName)) {
    throw new Error("当前主窗口已切换到其他资料库，请切回原资料库后再打开目标页面");
  }
};

const navigationCommands = {
  getWhiteboardById,
  getPdfById,
  getEbookById,
  getProjectById,
  getProjectItemByRef,
  getDatabaseItem,
  listDatabaseItems,
  getVibeLearningProject,
};

/** 页面栈可能尚未绑定（主窗口未就绪 / 非主窗口上下文），读不到就报 null */
const buildPageContext = () => {
  try {
    const entry = currentPageEntry(getPageNavigation().state);
    if (!entry) return null;
    return {
      key: entry.key,
      label: getPageMeta(entry.key)?.label ?? entry.key,
      params: entry.params,
      ...(entry.key === "plugin-page"
        ? { pluginContext: readPluginPageContext(entry.params) }
        : {}),
    };
  } catch {
    return null;
  }
};

const buildEditorContext = () => {
  const session = getActiveEditingSession();
  if (!session) return null;
  const inline = buildInlineEditorContextFromSnapshot({
    snapshot: session.snapshot,
    snapshotSource: "active-session",
    selection: session.selection,
    target: {
      contentId: session.contentId,
      entityType: session.entityType,
      entityId: session.entityId,
      source: "active-session",
    },
  });
  return {
    entityType: session.entityType,
    entityId: session.entityId,
    contentId: session.contentId,
    focused: session.focused,
    hasSelection: Boolean(session.selection && !session.selection.isCollapsed),
    selectedMarkdown: inline.selectedMarkdown,
    currentBlockMarkdown: inline.currentBlockMarkdown,
    selectionBefore: inline.selectionBefore,
    selectionAfter: inline.selectionAfter,
    documentLength: inline.documentLength,
  };
};

export const contextToolsProvider: MCPProviderDefinition = {
  id: "context-tools",
  name: "上下文与界面导航工具",
  description:
    "感知应用当前状态（页面、聚焦编辑器、各页面详情、应用版本），并在主窗口打开指定页面、实体、白板、PDF、数据表、项目、Notebook 或设置分区。",
  defaultEnabled: true,
  tools: () => [
    {
      name: "get_current_context",
      risk: "read",
      description:
        "获取用户当前的上下文：正在查看的页面（key/名称/参数，插件页面还包含作者提供的任意 JSON 上下文 pluginContext）、聚焦的编辑器（正文 contentId、选中文本、光标所在块及前后文）、以及当前打开的详情（待办、日程、项目、数据表、闪卡、番茄、PDF、电子书、白板、Notebook 等）。" +
        "当用户说「修改当前页面 / 这段话 / 光标处」等指代性请求时，先调用本工具定位目标：返回的 contentId 可直接传给 get_content_markdown、" +
        "apply_content_edit_operations 等内容编辑工具；选区为空时操作目标默认是光标所在块或全文。",
      parameters: {
        type: "object",
        properties: {} as Record<string, ToolParameterSchema>,
        required: [],
        additionalProperties: false,
      },
      executor: async () => {
        const result = {
          page: buildPageContext(),
          editor: buildEditorContext(),
          details: collectAppContext(),
        };
        return {
          content: JSON.stringify(result, null, 2),
        };
      },
    },
    {
      name: "open_app_target",
      displayName: "打开应用页面或内容",
      risk: "read",
      description:
        "在主窗口导航到指定页面、内容实体、白板、PDF、电子书（EPUB 等）、项目、数据表、Notebook 或设置分区。" +
        "新建白板后可调用本工具打开白板（waitForHost 默认 true，最长等待 3 秒至画布宿主就绪），再调用 get_whiteboard_context 进行编辑。" +
        "打开文章或项目文档时可传 compose=true 进入创作模式。",
      parameters: {
        type: "object",
        properties: {
          targetType: {
            type: "string",
            enum: [
              "page",
              "entity",
              "whiteboard",
              "pdf",
              "ebook",
              "project",
              "database",
              "notebook",
              "settings",
            ],
            description: "要打开的目标类型。",
          },
          pageKey: {
            type: "string",
            enum: [...TOP_LEVEL_PAGE_KEYS],
            description: "targetType=page 时的顶级页面 key。",
          },
          pageParams: {
            type: "object",
            additionalProperties: true,
            description:
              "targetType=page 时的可选参数（如 todos 的 selectedId/id，schedule 的 eventId，review 的 deckId/cardId，diary 的 date/moment，knowledge-map 的 focus）。",
          },
          entityKind: {
            type: "string",
            enum: [...ENTITY_KINDS],
            description: "targetType=entity 时的实体类型。",
          },
          id: {
            type: "integer",
            minimum: 1,
            description:
              "目标实体 ID（entityId / whiteboardId / pdfId / bookId / projectId / databaseItemId / notebookId）。",
          },
          dataTableId: {
            type: "integer",
            minimum: 1,
            description:
              "targetType=database 时可选，按 data_tables.id（list_data_tables 返回的 dataTableId）自动定位所属数据库页或项目嵌入表。",
          },
          itemId: {
            type: "integer",
            minimum: 1,
            description: "targetType=project 时可选，直接定位到该项目内的指定项目文档 ID。",
          },
          pageId: {
            type: "integer",
            minimum: 1,
            description: "targetType=whiteboard 时可选，打开指定子白板页（whiteboardContentId）。",
          },
          pageNumber: {
            type: "integer",
            minimum: 1,
            description: "targetType=pdf 时可选，跳转到指定页码（从 1 开始）。",
          },
          chapterIndex: {
            type: "integer",
            minimum: 0,
            description: "targetType=ebook 时可选，跳转到指定章节索引（从 0 开始）。",
          },
          cfi: {
            type: "string",
            description: "targetType=ebook 时可选，跳转到指定 EPUB CFI 位置。",
          },
          annotationId: {
            type: "integer",
            minimum: 1,
            description: "targetType=pdf 或 ebook 时可选，定位到指定标注 ID。",
          },
          resourceId: {
            type: "integer",
            minimum: 1,
            description: "targetType=notebook 时可选，打开指定资料 ID。",
          },
          compose: {
            type: "boolean",
            description:
              "targetType=entity（article/project-item）或 targetType=project（带 itemId）时是否进入创作模式。",
          },
          block: {
            type: "integer",
            minimum: 0,
            description: "targetType=entity 时可选，定位到正文顶层块索引（从 0 开始）。",
          },
          taskId: {
            type: "string",
            description: "targetType=entity 时可选，定位到正文内指定勾选项的 taskId。",
          },
          settingsSection: {
            type: "string",
            enum: [...SETTINGS_SECTION_KEYS],
            description: "targetType=settings 时的设置分区 key，省略则打开上次分区。",
          },
          waitForHost: {
            type: "boolean",
            description:
              "targetType=whiteboard 时是否等待画布宿主登记就绪（默认 true，最长等待 3 秒，可随时取消）。",
          },
        } as Record<string, ToolParameterSchema>,
        required: ["targetType"],
        additionalProperties: false,
      },
      executor: async (args, context) => {
        try {
          context?.signal?.throwIfAborted();
          assertActiveDatabaseForUi(context);
          const targetType = String(args.targetType ?? "");
          const commands = bindDatabaseCommands(navigationCommands, context);

          switch (targetType) {
            case "settings": {
              const section = args.settingsSection as SettingsSectionKey | undefined;
              if (section !== undefined && !SETTINGS_SECTION_KEYS.includes(section)) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: `无效的设置分区：${String(section)}`,
                  }),
                  isParameterError: true,
                };
              }
              useSettingsStore.getState().openSettings(section);
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "settings",
                  section: section ?? useSettingsStore.getState().section,
                }),
              };
            }

            case "page": {
              const pageKey = String(args.pageKey ?? "");
              if (!(TOP_LEVEL_PAGE_KEYS as readonly string[]).includes(pageKey)) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: `无效的页面 key：${pageKey || "未提供"}`,
                  }),
                  isParameterError: true,
                };
              }
              const pageParams =
                args.pageParams &&
                typeof args.pageParams === "object" &&
                !Array.isArray(args.pageParams)
                  ? (args.pageParams as Record<string, unknown>)
                  : undefined;
              useSettingsStore.getState().closeSettings();
              openPage(pageKey, pageParams);
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "page",
                  pageKey,
                }),
              };
            }

            case "entity": {
              const entityKind = args.entityKind as EntityRefKind | undefined;
              const id = parsePositiveInt(args.id);
              if (!entityKind || !ENTITY_KINDS.includes(entityKind) || !id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=entity 必须提供合法的 entityKind 和正整数 id",
                  }),
                  isParameterError: true,
                };
              }
              useSettingsStore.getState().closeSettings();
              await openEntity(
                { kind: entityKind, id },
                {
                  at: parseLocation(args),
                  compose: args.compose === true,
                }
              );
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "entity",
                  entityKind,
                  id,
                  compose: args.compose === true,
                }),
              };
            }

            case "whiteboard": {
              const id = parsePositiveInt(args.id);
              if (!id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=whiteboard 必须提供正整数 id（白板 ID）",
                  }),
                  isParameterError: true,
                };
              }
              const board = await commands.getWhiteboardById(id, "preview");
              if (!board) {
                return {
                  content: JSON.stringify({ ok: false, error: `白板 ${id} 不存在或已删除` }),
                };
              }
              const pageId = parsePositiveInt(args.pageId);
              useSettingsStore.getState().closeSettings();
              openPage("whiteboard-detail", {
                id,
                ...(pageId ? { page: pageId } : {}),
              });
              const shouldWait = args.waitForHost !== false;
              if (!shouldWait) {
                return {
                  content: JSON.stringify({
                    ok: true,
                    opened: true,
                    targetType: "whiteboard",
                    whiteboardId: id,
                    title: board.title,
                    documentId: board.documentId ?? null,
                  }),
                };
              }
              const host = await waitForActiveWhiteboardHost({
                databaseName:
                  context?.databaseName ?? useSettingStore.getState().setting.database.active,
                documentId: board.documentId,
                timeoutMs: 3000,
                signal: context?.signal,
              });
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "whiteboard",
                  whiteboardId: id,
                  title: board.title,
                  documentId: host?.documentId ?? board.documentId ?? null,
                  hostReady: Boolean(host),
                  ...(host
                    ? { activePageId: host.pageId }
                    : {
                        hint: "白板已打开但画布宿主尚未完成初始化，请稍候再调用 get_whiteboard_context 重试。",
                      }),
                }),
              };
            }

            case "pdf": {
              const id = parsePositiveInt(args.id);
              if (!id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=pdf 必须提供正整数 id（pdfId）",
                  }),
                  isParameterError: true,
                };
              }
              const pdf = await commands.getPdfById(id);
              if (!pdf) {
                return {
                  content: JSON.stringify({ ok: false, error: `PDF ${id} 不存在或已删除` }),
                };
              }
              const pageNumber = parsePositiveInt(args.pageNumber);
              const annotationId = parsePositiveInt(args.annotationId);
              useSettingsStore.getState().closeSettings();
              openPage("pdf-detail", {
                pdfId: id,
                ...(pageNumber ? { page: pageNumber } : {}),
                ...(annotationId ? { annotation: annotationId } : {}),
              });
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "pdf",
                  pdfId: id,
                  fileName: pdf.fileName,
                  ...(pageNumber ? { pageNumber } : {}),
                  ...(annotationId ? { annotationId } : {}),
                }),
              };
            }

            case "ebook": {
              const id = parsePositiveInt(args.id);
              if (!id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=ebook 必须提供正整数 id（bookId）",
                  }),
                  isParameterError: true,
                };
              }
              const book = await commands.getEbookById(id);
              if (!book) {
                return {
                  content: JSON.stringify({ ok: false, error: `电子书 ${id} 不存在或已删除` }),
                };
              }
              const chapterIndex =
                typeof args.chapterIndex === "number" &&
                Number.isSafeInteger(args.chapterIndex) &&
                args.chapterIndex >= 0
                  ? args.chapterIndex
                  : undefined;
              const cfi =
                typeof args.cfi === "string" && args.cfi.trim() ? args.cfi.trim() : undefined;
              const annotationId = parsePositiveInt(args.annotationId);
              useSettingsStore.getState().closeSettings();
              openPage("ebook-detail", {
                bookId: id,
                ...(chapterIndex !== undefined ? { chapter: chapterIndex } : {}),
                ...(cfi ? { cfi } : {}),
                ...(annotationId ? { annotation: annotationId } : {}),
              });
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "ebook",
                  bookId: id,
                  format: book.format,
                  title: book.title || book.fileName,
                  ...(chapterIndex !== undefined ? { chapterIndex } : {}),
                  ...(cfi ? { cfi } : {}),
                  ...(annotationId ? { annotationId } : {}),
                }),
              };
            }

            case "project": {
              const id = parsePositiveInt(args.id);
              if (!id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=project 必须提供正整数 id（projectId）",
                  }),
                  isParameterError: true,
                };
              }
              const project = await commands.getProjectById(id);
              if (!project) {
                return {
                  content: JSON.stringify({ ok: false, error: `项目 ${id} 不存在或已删除` }),
                };
              }
              const itemId = parsePositiveInt(args.itemId);
              useSettingsStore.getState().closeSettings();
              openPage("project-detail", {
                id,
                ...(itemId ? { itemId } : {}),
                ...(args.compose === true ? { layout: "compose" } : {}),
              });
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "project",
                  projectId: id,
                  title: project.title,
                  ...(itemId ? { itemId } : {}),
                }),
              };
            }

            case "database": {
              const id = parsePositiveInt(args.id);
              const dataTableId = parsePositiveInt(args.dataTableId);
              if (!id && !dataTableId) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=database 必须提供正整数 id 或 dataTableId",
                  }),
                  isParameterError: true,
                };
              }
              if (id) {
                const item = await commands.getDatabaseItem(id);
                if (item) {
                  useSettingsStore.getState().closeSettings();
                  openPage("database-detail", { id: item.id });
                  return {
                    content: JSON.stringify({
                      ok: true,
                      opened: true,
                      targetType: "database",
                      databaseItemId: item.id,
                      dataTableId: item.dataTableId,
                      title: item.title,
                    }),
                  };
                }
              }
              const lookupTableId = dataTableId ?? id;
              if (!lookupTableId) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=database 必须提供正整数 id 或 dataTableId",
                  }),
                  isParameterError: true,
                };
              }
              const allItems = await commands.listDatabaseItems();
              const matched = allItems.find(item => item.dataTableId === lookupTableId);
              if (matched) {
                useSettingsStore.getState().closeSettings();
                openPage("database-detail", { id: matched.id });
                return {
                  content: JSON.stringify({
                    ok: true,
                    opened: true,
                    targetType: "database",
                    databaseItemId: matched.id,
                    dataTableId: matched.dataTableId,
                    title: matched.title,
                  }),
                };
              }
              const embedded = await commands.getProjectItemByRef("data-table", lookupTableId);
              const mounted = embedded.find(item => item.projects.length > 0);
              if (mounted) {
                useSettingsStore.getState().closeSettings();
                openPage("project-detail", { id: mounted.projects[0], itemId: mounted.id });
                return {
                  content: JSON.stringify({
                    ok: true,
                    opened: true,
                    targetType: "project",
                    projectId: mounted.projects[0],
                    itemId: mounted.id,
                    dataTableId: lookupTableId,
                    title: mounted.title,
                  }),
                };
              }
              return {
                content: JSON.stringify({
                  ok: false,
                  error: `未找到对应数据表（id=${id ?? "无"}, dataTableId=${dataTableId ?? "无"}）`,
                }),
              };
            }

            case "notebook": {
              const id = parsePositiveInt(args.id);
              if (!id) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: "targetType=notebook 必须提供正整数 id（学习项目 ID）",
                  }),
                  isParameterError: true,
                };
              }
              const notebook = await commands.getVibeLearningProject(id);
              if (!notebook) {
                return {
                  content: JSON.stringify({ ok: false, error: `Notebook ${id} 不存在或已删除` }),
                };
              }
              const resourceId = parsePositiveInt(args.resourceId);
              useSettingsStore.getState().closeSettings();
              openPage("vibe-learning-detail", {
                id,
                ...(resourceId ? { resourceId } : {}),
              });
              return {
                content: JSON.stringify({
                  ok: true,
                  opened: true,
                  targetType: "notebook",
                  notebookId: id,
                  title: notebook.title,
                  ...(resourceId ? { resourceId } : {}),
                }),
              };
            }

            default:
              return {
                content: JSON.stringify({
                  ok: false,
                  error: `不支持的 targetType：${targetType || "未提供"}`,
                }),
                isParameterError: true,
              };
          }
        } catch (error) {
          return {
            content: JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
          };
        }
      },
    },
    {
      name: "get_app_info",
      risk: "read",
      description:
        "获取应用的全局信息：应用版本、运行时版本（Node / Electron / Chrome）、平台与语言环境。",
      parameters: {
        type: "object",
        properties: {} as Record<string, ToolParameterSchema>,
        required: [],
        additionalProperties: false,
      },
      executor: async () => {
        const versions = await getVersions().catch((error: unknown) => {
          console.warn("[tool] 读取应用版本信息失败，按未知返回", error);
          return null;
        });
        const info = {
          appVersion: versions?.app ?? null,
          runtime: versions
            ? { node: versions.node, electron: versions.electron, chrome: versions.chrome }
            : null,
          platform: navigator.platform,
          language: navigator.language,
          locale: Intl.DateTimeFormat().resolvedOptions().locale ?? null,
        };
        return {
          content: JSON.stringify(info, null, 2),
        };
      },
    },
  ],
};

/**
 * 搜索面板元数据 —— 内容类型映射（IndexType → 面板呈现/跳转目标）与命令源。
 *
 * 命令源消费 app/navigation.ts 的真实模块清单（分组/图标与侧边栏同源，单一事实源），
 * 外加真实可执行的动作（切换深浅主题）；未接线的动作不进面板。
 * 内容详情页（card-detail 等）迁移前，内容命中跳对应模块列表页。
 */

import { searchMessages, searchTranslator } from "./i18n";
import { appMessages } from "@/app/i18n/messages";
import {
  Layers,
  FileText,
  PenLine,
  FolderKanban,
  Globe,
  Highlighter,
  SunMoon,
  MessageCircle,
  CalendarPlus,
  CalendarDays,
  ListPlus,
  ListTodo,
  Presentation,
  FlaskConical,
  BookOpen,
  Video,
  AudioLines,
  Table,
  Repeat,
  FileDown,
  Command,
  Activity,
  PackageOpen,
  FolderInput,
  Puzzle,
  Camera,
  Keyboard,
  type LucideIcon,
  Map as MapIcon,
} from "lucide-react";
import { NAV_SECTIONS, NAV_FOOTER } from "@/app/navigation";
import { getPageMeta } from "@/page/core/pageMeta";
import { isMaterialKind, MATERIAL_KINDS } from "@/entity/material";
import type { ContentIndexType, IndexType } from "@/types";
import { CATALOG_SEARCH_TYPES, type CatalogSearchType } from "@/types/search";
import type { PluginHost } from "@tau/plugins/host";

export type PaletteSearchType = IndexType | CatalogSearchType | "document-task" | "database-row";

/** 内容实体类型 → 面板呈现（标签/类型色/图标）与跳转目标模块 */
export const CONTENT_TYPES: Record<
  PaletteSearchType,
  { label: string; navKey?: string; tag: string; icon: LucideIcon }
> = {
  card: {
    get label() {
      return searchTranslator.t("type.card");
    },
    navKey: "cards",
    tag: "bg-ok-soft text-ok",
    icon: Layers,
  },
  article: {
    get label() {
      return searchTranslator.t("type.article");
    },
    navKey: "articles",
    tag: "bg-info-soft text-info",
    icon: FileText,
  },
  "project-item": {
    get label() {
      return searchTranslator.t("type.project-item");
    },
    navKey: "projects",
    tag: "bg-tag-4-soft text-tag-4",
    icon: FolderKanban,
  },
  "diary-moment": {
    get label() {
      return searchTranslator.t("type.diary-moment");
    },
    navKey: "diary",
    tag: "bg-warn-soft text-warn",
    icon: PenLine,
  },
  // 外部材料：命中后经 openMaterialTarget 打开到原处，navKey 只在无法定位时兜底；摘录没有固定入口
  excerpt: {
    get label() {
      return searchTranslator.t("type.excerpt");
    },
    tag: "bg-tag-2-soft text-tag-2",
    icon: Highlighter,
  },
  "pdf-annotation": {
    get label() {
      return searchTranslator.t("type.pdf-annotation");
    },
    navKey: "pdfs",
    tag: "bg-tag-1-soft text-tag-1",
    icon: FileText,
  },
  "web-clip": {
    get label() {
      return searchTranslator.t("type.web-clip");
    },
    navKey: "projects",
    tag: "bg-tag-3-soft text-tag-3",
    icon: Globe,
  },
  // 插件自建的内容：类型名取插件声明，这里是兜底；不设范围 chip，只出现在「全部」
  "plugin-entity": {
    get label() {
      return searchTranslator.t("type.plugin-entity");
    },
    tag: "bg-tag-5-soft text-tag-5",
    icon: Puzzle,
  },
  todo: {
    get label() {
      return searchTranslator.t("type.todo");
    },
    navKey: "todos",
    tag: "bg-warn-soft text-warn",
    icon: ListTodo,
  },
  "calendar-event": {
    get label() {
      return searchTranslator.t("type.calendar-event");
    },
    navKey: "schedule",
    tag: "bg-info-soft text-info",
    icon: CalendarDays,
  },
  "document-task": {
    get label() {
      return searchTranslator.t("type.document-task");
    },
    navKey: "todos",
    tag: "bg-warn-soft text-warn",
    icon: ListTodo,
  },
  project: {
    get label() {
      return searchTranslator.t("type.project");
    },
    navKey: "projects",
    tag: "bg-tag-4-soft text-tag-4",
    icon: FolderKanban,
  },
  whiteboard: {
    get label() {
      return searchTranslator.t("type.whiteboard");
    },
    navKey: "whiteboard",
    tag: "bg-info-soft text-info",
    icon: Presentation,
  },
  notebook: {
    get label() {
      return searchTranslator.t("type.notebook");
    },
    navKey: "vibe-learning",
    tag: "bg-tag-2-soft text-tag-2",
    icon: FlaskConical,
  },
  pdf: {
    get label() {
      return searchTranslator.t("type.pdf");
    },
    navKey: "pdfs",
    tag: "bg-tag-1-soft text-tag-1",
    icon: BookOpen,
  },
  ebook: {
    get label() {
      return searchTranslator.t("type.ebook");
    },
    navKey: "pdfs",
    tag: "bg-accent-soft text-accent-text",
    icon: BookOpen,
  },
  "video-note": {
    get label() {
      return searchTranslator.t("type.video-note");
    },
    navKey: "media-notes",
    tag: "bg-tag-2-soft text-tag-2",
    icon: Video,
  },
  "audio-note": {
    get label() {
      return searchTranslator.t("type.audio-note");
    },
    navKey: "media-notes",
    tag: "bg-tag-3-soft text-tag-3",
    icon: AudioLines,
  },
  "chat-session": {
    get label() {
      return searchTranslator.t("type.chat-session");
    },
    navKey: "chat",
    tag: "bg-tag-3-soft text-tag-3",
    icon: MessageCircle,
  },
  database: {
    get label() {
      return searchTranslator.t("type.database");
    },
    navKey: "databases",
    tag: "bg-tag-4-soft text-tag-4",
    icon: Table,
  },
  "database-row": {
    get label() {
      return searchTranslator.t("type.database-row");
    },
    navKey: "databases",
    tag: "bg-tag-4-soft text-tag-4",
    icon: Table,
  },
  flashcard: {
    get label() {
      return searchTranslator.t("type.flashcard");
    },
    navKey: "review",
    tag: "bg-ok-soft text-ok",
    icon: Repeat,
  },
};

/** 「摘录」一个范围覆盖三类外部材料 */
export type PaletteScope = ContentIndexType | CatalogSearchType | "material" | "cmd";

export type ScopeGroupKey = "notes" | "projects" | "plans" | "files" | "other";

/** 「更多」浮层的分组；全部范围的唯一登记处，SCOPE_ORDER 由此展开 */
export const SCOPE_GROUPS: { key: ScopeGroupKey; scopes: PaletteScope[] }[] = [
  { key: "notes", scopes: ["card", "article", "diary-moment", "material", "flashcard"] },
  { key: "projects", scopes: ["project", "project-item"] },
  { key: "plans", scopes: ["todo", "calendar-event"] },
  {
    key: "files",
    scopes: ["whiteboard", "notebook", "pdf", "ebook", "video-note", "audio-note", "database"],
  },
  { key: "other", scopes: ["chat-session", "cmd"] },
];

/** 全部范围的规范顺序：「全部」由空 scopes 集表达，不单列 */
export const SCOPE_ORDER: PaletteScope[] = SCOPE_GROUPS.flatMap(g => g.scopes);

/** chips 行最多放几个类型（不含「全部」「更多」），保证一行放得下 */
export const SCOPE_ROW_LIMIT = 6;

/** 没有筛选记录时的常用类型，次数相同时也按此先后 */
const DEFAULT_FREQUENT_SCOPES: PaletteScope[] = [
  "card",
  "article",
  "project",
  "diary-moment",
  "todo",
  "cmd",
];

/** 空输入时的 chips 排位：按筛选次数降序，同次数按默认常用 → 规范顺序 */
export function scopesByUsage(usage: Partial<Record<PaletteScope, number>>): PaletteScope[] {
  const base = [
    ...DEFAULT_FREQUENT_SCOPES,
    ...SCOPE_ORDER.filter(s => !DEFAULT_FREQUENT_SCOPES.includes(s)),
  ];
  return base.sort((a, b) => (usage[b] ?? 0) - (usage[a] ?? 0));
}

/** 有输入时的 chips 排位：只留有命中的类型，按命中数降序 */
export function scopesByHits(counts: ReadonlyMap<PaletteScope, number>): PaletteScope[] {
  return SCOPE_ORDER.filter(s => (counts.get(s) ?? 0) > 0).sort(
    (a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0)
  );
}

/**
 * 从排位里取出 chips 行：已选类型一定在行内（排位外的钉在末尾），其余按排位补满
 * limit；选中排位内的类型不改变行的组成，避免点击后 chips 挪位。
 */
export function scopeRow(
  ranked: PaletteScope[],
  selected: ReadonlySet<PaletteScope>,
  limit = SCOPE_ROW_LIMIT
): { row: PaletteScope[]; overflow: PaletteScope[] } {
  const others = ranked.filter(s => !selected.has(s));
  const keep = new Set([...selected, ...others.slice(0, Math.max(0, limit - selected.size))]);
  const row = [
    ...ranked.filter(s => keep.has(s)),
    ...[...selected].filter(s => !ranked.includes(s)),
  ];
  return { row, overflow: SCOPE_ORDER.filter(s => !row.includes(s)) };
}

/** 范围 → 检索的索引类型（命令范围不检索内容） */
export function scopeTypes(scope: PaletteScope): PaletteSearchType[] {
  if (scope === "cmd") return [];
  if (scope === "todo") return ["todo", "document-task"];
  if (scope === "database") return ["database", "database-row"];
  return scope === "material" ? [...MATERIAL_KINDS] : [scope];
}

/** 结果类型归到哪个范围 chip（三类材料都算「摘录」）；插件内容没有 chip */
export function scopeOfType(type: PaletteSearchType): PaletteScope | null {
  if (type === "plugin-entity") return null;
  if (type === "document-task") return "todo";
  if (type === "database-row") return "database";
  return isMaterialKind(type) ? "material" : type;
}

export function isCatalogSearchType(type: PaletteSearchType): type is CatalogSearchType {
  return CATALOG_SEARCH_TYPES.some(value => value === type);
}

export function scopeLabel(scope: PaletteScope): string {
  if (scope === "cmd") return searchTranslator.t("scope.cmd");
  return scope === "material" ? searchTranslator.t("scope.material") : CONTENT_TYPES[scope].label;
}

export function scopeIcon(scope: PaletteScope): LucideIcon {
  if (scope === "cmd") return Command;
  return scope === "material" ? Highlighter : CONTENT_TYPES[scope].icon;
}

/* ---------- 命令源 ---------- */

export interface PaletteCommand {
  id: string;
  label: string;
  section: string;
  /** 次行文案，缺省显示 section */
  sub?: string;
  icon: LucideIcon;
  /** 英文别名（小写包含匹配） */
  keywords?: string;
  /** 对应全局快捷键表达式（供面板行右侧展示键帽提示） */
  shortcut?: string;
  kind: "page" | "action" | "plugin";
  run?: () => void | Promise<unknown>;
  pageKey?: string;
  action?:
    | "cycle-theme"
    | "open-settings"
    | "open-shortcuts"
    | "open-shortcuts-settings"
    | "capture-todo"
    | "capture-event"
    | "toggle-assist"
    | "open-markdown"
    | "export-markdown"
    | "import-batch"
    | "export-perf-snapshot"
    | "send-feedback"
    | "capture-feedback";
}

let cached: PaletteCommand[] | null = null;

export function pluginPaletteCommands(
  host: Pick<PluginHost, "listCommands" | "executeCommand">
): PaletteCommand[] {
  return host.listCommands().map(command => ({
    id: `plugin:${command.id}`,
    label: command.title,
    get section() {
      return searchTranslator.t("section.plugin");
    },
    get sub() {
      return searchTranslator.t("plugin.from", { name: command.pluginName });
    },
    keywords: command.pluginName,
    icon: Command,
    kind: "plugin",
    run: () => host.executeCommand(command.id),
  }));
}

export function paletteCommands(): PaletteCommand[] {
  if (cached) return cached;
  const pages: PaletteCommand[] = [
    ...NAV_SECTIONS.flatMap(section =>
      section.items.map(item => ({
        id: `page:${item.key}`,
        get label() {
          return item.label;
        },
        get section() {
          return section.label;
        },
        icon: item.icon,
        kind: "page" as const,
        pageKey: item.key,
      }))
    ),
    ...NAV_FOOTER.map(item =>
      item.opensWindow === "feedback"
        ? {
            id: "action:send-feedback",
            get label() {
              return searchTranslator.t("command.send-feedback");
            },
            get section() {
              return searchTranslator.t("section.tools");
            },
            icon: item.icon,
            keywords: "feedback bug report issue suggest 反馈 问题 建议 报错 截图",
            kind: "action" as const,
            action: "send-feedback" as const,
          }
        : item.opensOverlay === "settings"
          ? {
              id: "action:open-settings",
              get label() {
                return item.label;
              },
              get section() {
                return searchTranslator.t("section.tools");
              },
              icon: item.icon,
              keywords: "settings preferences 设置 偏好 配置",
              shortcut: "Mod+,",
              kind: "action" as const,
              action: "open-settings" as const,
            }
          : {
              id: `page:${item.key}`,
              get label() {
                return item.label;
              },
              get section() {
                return searchTranslator.t("section.tools");
              },
              icon: item.icon,
              kind: "page" as const,
              pageKey: item.key,
            }
    ),
  ];
  cached = [
    ...pages,
    ...(import.meta.env.DEV
      ? [
          {
            id: "page:plugin-workbench",
            get label() {
              return searchTranslator.t("command.plugin-workbench");
            },
            get section() {
              return searchTranslator.t("section.dev");
            },
            icon: Command,
            keywords: "plugin 插件 开发 启用 停用",
            kind: "page" as const,
            pageKey: "plugin-workbench",
          },
        ]
      : []),
    {
      // 知识地图入口在标题栏，不在侧边栏
      id: "page:knowledge-map",
      get label() {
        return searchTranslator.t("command.knowledge-map");
      },
      get section() {
        return searchTranslator.t("section.knowledge");
      },
      icon: MapIcon,
      keywords: "map graph 图谱 地图 关联 主题",
      kind: "page",
      pageKey: "knowledge-map",
    },
    {
      id: "action:cycle-theme",
      get label() {
        return searchTranslator.t("command.cycle-theme");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: SunMoon,
      keywords: "theme dark light 外观",
      kind: "action",
      action: "cycle-theme",
    },
    {
      id: "action:toggle-assist",
      get label() {
        return searchTranslator.t("command.toggle-assist");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: MessageCircle,
      keywords: "ai chat assistant dock 对话 助手 停靠 ctrl+j",
      shortcut: "Mod+J",
      kind: "action",
      action: "toggle-assist",
    },
    {
      id: "action:capture-todo",
      get label() {
        return searchTranslator.t("command.capture-todo");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: ListPlus,
      keywords: "todo task add 待办 任务 新建",
      kind: "action",
      action: "capture-todo",
    },
    {
      id: "action:capture-event",
      get label() {
        return searchTranslator.t("command.capture-event");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: CalendarPlus,
      keywords: "event schedule calendar add 日程 日历 新建",
      kind: "action",
      action: "capture-event",
    },
    {
      id: "action:open-markdown",
      get label() {
        return searchTranslator.t("command.open-markdown");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: FileDown,
      keywords: "markdown md open folder file 打开 本地 文件夹 typora",
      kind: "action",
      action: "open-markdown",
    },
    {
      id: "action:import-batch",
      get label() {
        return searchTranslator.t("command.import-batch");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: FolderInput,
      keywords:
        "import folder zip markdown obsidian typora notion airtable migrate 导入 批量 文件夹 压缩包 迁移 迁入 笔记 在线",
      kind: "action",
      action: "import-batch",
    },
    {
      id: "action:export-markdown",
      get label() {
        return searchTranslator.t("command.export-markdown");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: PackageOpen,
      keywords:
        "export zip markdown obsidian backup migrate 导出 打包 压缩包 备份 迁移 迁出 项目 文章 卡片 全部 资源 图片",
      kind: "action",
      action: "export-markdown",
    },
    {
      id: "action:export-perf-snapshot",
      get label() {
        return searchTranslator.t("command.export-perf-snapshot");
      },
      get section() {
        return searchTranslator.t("section.action");
      },
      icon: Activity,
      keywords: "perf performance lag jank snapshot diagnose 卡顿 性能 诊断 日志",
      kind: "action",
      action: "export-perf-snapshot",
    },
    {
      id: "action:capture-feedback",
      get label() {
        return searchTranslator.t("command.capture-feedback");
      },
      get section() {
        return searchTranslator.t("section.tools");
      },
      icon: Camera,
      keywords: "feedback screenshot capture bug report 反馈 截图 截屏 问题",
      kind: "action",
      action: "capture-feedback",
    },
    {
      id: "action:open-shortcuts",
      get label() {
        return searchTranslator.t("command.open-shortcuts");
      },
      get section() {
        return searchTranslator.t("section.tools");
      },
      icon: Keyboard,
      keywords: "shortcuts hotkey keybinding help ? 快捷键 按键 速查 帮助",
      shortcut: "Mod+Shift+/",
      kind: "action",
      action: "open-shortcuts",
    },
    {
      id: "action:open-shortcuts-settings",
      get label() {
        return searchTranslator.t("command.open-shortcuts-settings");
      },
      get section() {
        return searchTranslator.t("section.tools");
      },
      icon: Keyboard,
      keywords: "shortcuts settings hotkey keybinding 快捷键 设置 全部按键",
      kind: "action",
      action: "open-shortcuts-settings",
    },
  ];
  for (const command of cached) {
    const key = command.id.replace(/^(?:action|page):/, "command.");
    const label = command.pageKey ? getPageMeta(command.pageKey)?.label : undefined;
    const navKey =
      typeof label === "object" && label.kind === "i18n"
        ? label.key
        : command.id === "action:open-settings"
          ? "nav.settings"
          : undefined;
    const aliases = Object.values(searchMessages.resources)
      .map(resource => resource[key])
      .filter(Boolean);
    if (navKey)
      aliases.push(
        ...Object.values(appMessages.resources)
          .map(resource => resource[navKey])
          .filter(Boolean)
      );
    command.keywords = [command.keywords, command.id, ...aliases].filter(Boolean).join(" ");
  }
  return cached;
}

/** 命令即时过滤（label / 分组 / 英文别名的小写包含匹配） */
export function matchCommands(commands: PaletteCommand[], q: string): PaletteCommand[] {
  if (!q) return commands;
  return commands.filter(
    c =>
      c.label.toLowerCase().includes(q) ||
      c.section.toLowerCase().includes(q) ||
      (c.keywords?.toLowerCase().includes(q) ?? false)
  );
}

/* ---------- 访问记录可回跳判定 ---------- */

/**
 * 访问记录只存 page key，故只有 single 页面（无参即可还原实例）能作为「最近访问/常用」
 * 条目重放；params/multi 二级页缺 id 无法定位，push 会被参数净化整条拒绝，条目点了没反应。
 * 写入端（AppShell 记录）与展示端（SearchPalette 渲染）共用本判据，存量持久化记录同此过滤。
 */
export function isReplayableVisit(key: string): boolean {
  return getPageMeta(key)?.match === "single";
}

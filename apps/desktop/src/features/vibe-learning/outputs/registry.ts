/**
 * Notebook 内置产物的声明式注册表（defineNotebookOutput）：
 * 统一承载产物图标、本地化文案、生成弹窗配置、后台落库策略、流式预览类型与对话工具能力，
 * 避免新增产物时在 appMeta / GenerateDialog / TaskStage / runner / productTools 等处维护平行 switch。
 */

import {
  CircleHelp,
  FileBarChart,
  FileText,
  Highlighter,
  ListOrdered,
  Network,
  PenLine,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import { PPT_TEMPLATES } from "@/constants/ppt-templates";
import { REPORT_TEMPLATES } from "@/constants/report-templates";
import type { VLNoteType } from "@/types/vibe-learning";
import { notebookTranslator } from "../i18n";
import { ARTICLE_STYLES } from "../views/VibeLearningView/generate/styles";
import type { VLTaskKind } from "../views/VibeLearningView/tasks/store";

const t = notebookTranslator.t;

export type GenerateAppKey =
  | "outline"
  | "highlights"
  | "article"
  | "mindmap"
  | "ppt"
  | "report"
  | "quiz";

export type NoteOutputSurface = "document" | "mindmap" | "ppt" | "report";

export type OutputStreamView = "markdown" | "mindmap" | "html" | "quiz";

export interface OutputStyleOption {
  label: string;
  description: string;
  value: string;
}

export interface NotebookOutputDefinition {
  readonly key: GenerateAppKey;
  readonly icon: LucideIcon;
  /** 稳定的中文协议名（供对话工具 schema 使用，不随界面语言切换） */
  readonly toolLabel: string;
  readonly label: string;
  readonly dialog: {
    readonly subtitle: string;
    readonly placeholder: string;
    readonly width?: number;
  };
  readonly storage:
    | {
        readonly kind: "note";
        readonly noteType: VLNoteType;
        readonly defaultTitle: string;
        readonly surface: NoteOutputSurface;
      }
    | { readonly kind: "quiz" };
  readonly generation: {
    /** 正文可边生成边落库（中途退出也保留已写内容） */
    readonly liveSave: boolean;
    /** 停止 / 失败时保留半截输出 */
    readonly keepPartial: boolean;
    readonly streamView: OutputStreamView;
    /** 是否出现在阅读区底部「基于这份资料」直达按钮 */
    readonly quickBar?: boolean;
  };
  /** 支持由对话工具 vibe_learning_save_note 直接保存时声明提示 */
  readonly chatSave?: { readonly hint: string };
  /** 生成时可选或必选风格/模板 */
  readonly style?: {
    readonly required: boolean;
    readonly options: () => OutputStyleOption[];
  };
}

export function defineNotebookOutput<const T extends NotebookOutputDefinition>(definition: T): T {
  return definition;
}

export const NOTEBOOK_OUTPUTS: readonly NotebookOutputDefinition[] = [
  defineNotebookOutput({
    key: "outline",
    icon: ListOrdered,
    toolLabel: "学习大纲",
    get label() {
      return t("kind.outline");
    },
    dialog: {
      get subtitle() {
        return t("generate.outlineSubtitle");
      },
      get placeholder() {
        return t("generate.outlinePlaceholder");
      },
    },
    storage: {
      kind: "note",
      noteType: "outline",
      defaultTitle: "学习大纲",
      surface: "document",
    },
    generation: {
      liveSave: true,
      keepPartial: true,
      streamView: "markdown",
      quickBar: true,
    },
    chatSave: { hint: "Markdown 标题 / 列表分层" },
  }),
  defineNotebookOutput({
    key: "highlights",
    icon: Highlighter,
    toolLabel: "重点提炼",
    get label() {
      return t("kind.highlights");
    },
    dialog: {
      get subtitle() {
        return t("generate.highlightsSubtitle");
      },
      get placeholder() {
        return t("generate.highlightsPlaceholder");
      },
    },
    storage: {
      kind: "note",
      noteType: "highlights",
      defaultTitle: "重点提炼",
      surface: "document",
    },
    generation: {
      liveSave: true,
      keepPartial: true,
      streamView: "markdown",
      quickBar: true,
    },
    chatSave: { hint: "Markdown" },
  }),
  defineNotebookOutput({
    key: "article",
    icon: FileText,
    toolLabel: "文章",
    get label() {
      return t("kind.article");
    },
    dialog: {
      get subtitle() {
        return t("generate.articleSubtitle");
      },
      get placeholder() {
        return t("generate.articlePlaceholder");
      },
    },
    storage: {
      kind: "note",
      noteType: "article",
      defaultTitle: "学习文章",
      surface: "document",
    },
    generation: {
      liveSave: true,
      keepPartial: true,
      streamView: "markdown",
    },
    chatSave: { hint: "Markdown 长文" },
    style: {
      required: false,
      options: () =>
        ARTICLE_STYLES.map(s => ({
          label: s.toolLabel,
          description: s.toolDescription,
          value: s.value,
        })),
    },
  }),
  defineNotebookOutput({
    key: "mindmap",
    icon: Network,
    toolLabel: "思维导图",
    get label() {
      return t("kind.mindmap");
    },
    dialog: {
      get subtitle() {
        return t("generate.mindmapSubtitle");
      },
      get placeholder() {
        return t("generate.mindmapPlaceholder");
      },
    },
    storage: {
      kind: "note",
      noteType: "mindmap",
      defaultTitle: "思维导图",
      surface: "mindmap",
    },
    generation: {
      liveSave: false,
      keepPartial: true,
      streamView: "mindmap",
      quickBar: true,
    },
    chatSave: { hint: "用 # / ## / ### 或嵌套列表表示层级，根节点只有一个" },
  }),
  defineNotebookOutput({
    key: "ppt",
    icon: Presentation,
    toolLabel: "PPT",
    get label() {
      return t("kind.ppt");
    },
    dialog: {
      get subtitle() {
        return t("generate.pptSubtitle");
      },
      get placeholder() {
        return t("generate.pptPlaceholder");
      },
      width: 720,
    },
    storage: {
      kind: "note",
      noteType: "ppt",
      defaultTitle: "演示文稿",
      surface: "ppt",
    },
    generation: {
      liveSave: false,
      keepPartial: false,
      streamView: "html",
    },
    style: {
      required: true,
      options: () =>
        PPT_TEMPLATES.map(tpl => ({
          label: tpl.name,
          description: tpl.description,
          value: tpl.id,
        })),
    },
  }),
  defineNotebookOutput({
    key: "report",
    icon: FileBarChart,
    toolLabel: "报告",
    get label() {
      return t("kind.report");
    },
    dialog: {
      get subtitle() {
        return t("generate.reportSubtitle");
      },
      get placeholder() {
        return t("generate.reportPlaceholder");
      },
      width: 720,
    },
    storage: {
      kind: "note",
      noteType: "report",
      defaultTitle: "报告",
      surface: "report",
    },
    generation: {
      liveSave: false,
      keepPartial: false,
      streamView: "html",
    },
    style: {
      required: true,
      options: () =>
        REPORT_TEMPLATES.map(tpl => ({
          label: tpl.name,
          description: tpl.description,
          value: tpl.id,
        })),
    },
  }),
  defineNotebookOutput({
    key: "quiz",
    icon: CircleHelp,
    toolLabel: "测验",
    get label() {
      return t("kind.quiz");
    },
    dialog: {
      get subtitle() {
        return t("generate.quizSubtitle");
      },
      get placeholder() {
        return t("generate.quizPlaceholder");
      },
    },
    storage: { kind: "quiz" },
    generation: {
      liveSave: false,
      keepPartial: false,
      streamView: "quiz",
      quickBar: true,
    },
  }),
];

const OUTPUT_BY_KEY = new Map<string, NotebookOutputDefinition>(
  NOTEBOOK_OUTPUTS.map(output => [output.key, output])
);

const OUTPUT_BY_NOTE_TYPE = new Map<VLNoteType, NotebookOutputDefinition>(
  NOTEBOOK_OUTPUTS.flatMap(output =>
    output.storage.kind === "note" ? [[output.storage.noteType, output] as const] : []
  )
);

export function getNotebookOutput(key: string): NotebookOutputDefinition | undefined {
  return OUTPUT_BY_KEY.get(key);
}

export function getNoteSurface(type: VLNoteType | undefined): NoteOutputSurface {
  if (!type || type === "note") return "document";
  const output = OUTPUT_BY_NOTE_TYPE.get(type);
  return output?.storage.kind === "note" ? output.storage.surface : "document";
}

export const NOTE_ICONS: Record<VLNoteType, LucideIcon> = {
  note: PenLine,
  outline: OUTPUT_BY_KEY.get("outline")?.icon ?? ListOrdered,
  highlights: OUTPUT_BY_KEY.get("highlights")?.icon ?? Highlighter,
  article: OUTPUT_BY_KEY.get("article")?.icon ?? FileText,
  mindmap: OUTPUT_BY_KEY.get("mindmap")?.icon ?? Network,
  ppt: OUTPUT_BY_KEY.get("ppt")?.icon ?? Presentation,
  report: OUTPUT_BY_KEY.get("report")?.icon ?? FileBarChart,
};

export const QUICK_GENERATE_OUTPUTS = NOTEBOOK_OUTPUTS.filter(o => o.generation.quickBar);
export const MORE_GENERATE_OUTPUTS = NOTEBOOK_OUTPUTS.filter(o => !o.generation.quickBar);

export const LIVE_SAVE_TASK_KINDS: readonly VLTaskKind[] = NOTEBOOK_OUTPUTS.filter(
  o => o.generation.liveSave
).map(o => o.key);

export const KEEP_PARTIAL_TASK_KINDS: readonly VLTaskKind[] = NOTEBOOK_OUTPUTS.filter(
  o => o.generation.keepPartial
).map(o => o.key);

export const NOTE_PLACEHOLDER_BY_KIND: Partial<
  Record<VLTaskKind, { type: VLNoteType; title: string }>
> = Object.fromEntries(
  NOTEBOOK_OUTPUTS.flatMap(o =>
    o.storage.kind === "note"
      ? [[o.key, { type: o.storage.noteType, title: o.storage.defaultTitle }] as const]
      : []
  )
);

export const CHAT_SAVE_NOTE_TYPES: ReadonlyArray<{
  type: VLNoteType;
  label: string;
  hint: string;
}> = [
  { type: "note", label: "笔记", hint: "普通 Markdown" },
  ...NOTEBOOK_OUTPUTS.flatMap(o =>
    o.chatSave && o.storage.kind === "note"
      ? [{ type: o.storage.noteType, label: o.toolLabel, hint: o.chatSave.hint }]
      : []
  ),
];

export const TASK_DIALOG_COPY: Record<VLTaskKind, { subtitle: string; placeholder: string }> = {
  ...(Object.fromEntries(NOTEBOOK_OUTPUTS.map(o => [o.key, o.dialog])) as Record<
    GenerateAppKey,
    { subtitle: string; placeholder: string }
  >),
  plugin: {
    subtitle: "",
    get placeholder() {
      return t("generate.pluginPlaceholder");
    },
  },
  ppt_edit: {
    get subtitle() {
      return t("generate.editPptSubtitle");
    },
    get placeholder() {
      return t("generate.editPptPlaceholder");
    },
  },
  report_edit: {
    get subtitle() {
      return t("generate.editReportSubtitle");
    },
    get placeholder() {
      return t("generate.editReportPlaceholder");
    },
  },
};

export function getTaskStreamView(kind: VLTaskKind): OutputStreamView | "plugin" {
  if (kind === "plugin") return "plugin";
  if (kind === "ppt_edit" || kind === "report_edit") return "html";
  return OUTPUT_BY_KEY.get(kind)?.generation.streamView ?? "markdown";
}

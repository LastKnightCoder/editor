import { DEFAULT_QUICK_TODO_SHORTCUT } from "@/commands/contracts/quick-todo-shortcut";
/**
 * 电脑版快捷键单一注册表与纯函数匹配器。
 *
 * 供「就地速查浮层」「设置 › 快捷键」「命令面板」共同消费，保持按键与说明一致。
 * Mod 按平台渲染为 ⌘（macOS）或 Ctrl（Windows/Linux），Alt 按平台渲染为 ⌥ 或 Alt，Shift 为 ⇧ 或 Shift。
 */

import type { ShortcutsMessageKey } from "./i18n";

export type ShortcutScopeId =
  | "global"
  | "editor"
  | "whiteboard"
  | "pdf"
  | "ai-video"
  | "flashcards"
  | "daily";

export interface ShortcutEntry {
  id: string;
  actionKey: ShortcutsMessageKey;
  /** 主快捷键表达式（如 Mod+K、Alt+1-5、Space、# / - / >） */
  keys: string;
  /** 同一操作的另一组按键或配对按键 */
  alt?: string;
  hintKey?: ShortcutsMessageKey;
  noteKey?: ShortcutsMessageKey;
  /** 所属功能开关（关闭对应功能后隐藏该条） */
  featureKey?: string;
}

export interface ShortcutSubgroupDef {
  id: string;
  titleKey: ShortcutsMessageKey;
  featureKey?: string;
  items: readonly ShortcutEntry[];
}

export interface ShortcutScopeDef {
  id: ShortcutScopeId;
  labelKey: ShortcutsMessageKey;
  descKey: ShortcutsMessageKey;
  /** 任一启用即展示该分组；缺省表示始终展示 */
  featureKeys?: readonly string[];
  items?: readonly ShortcutEntry[];
  subgroups?: readonly ShortcutSubgroupDef[];
}

export const SHORTCUT_SCOPES: readonly ShortcutScopeDef[] = [
  {
    id: "global",
    labelKey: "scope.global.label",
    descKey: "scope.global.desc",
    items: [
      { id: "global.palette", actionKey: "action.global.palette", keys: "Mod+K", alt: "Mod+P" },
      {
        id: "global.shortcuts",
        actionKey: "action.global.shortcuts",
        keys: "Mod+Shift+/",
        alt: "?",
      },
      { id: "global.settings", actionKey: "action.global.settings", keys: "Mod+," },
      {
        id: "global.assist",
        actionKey: "action.global.assist",
        keys: "Mod+J",
        featureKey: "chat",
      },
      {
        id: "global.quickChat",
        actionKey: "action.global.quickChat",
        keys: "Mod+Shift+J",
        featureKey: "chat",
      },
      { id: "global.find", actionKey: "action.global.find", keys: "Mod+F" },
      {
        id: "global.quickNote",
        actionKey: "action.global.quickNote",
        keys: "Mod+Shift+N",
        noteKey: "note.global.quickNote",
      },
      {
        id: "global.quickTodo",
        actionKey: "action.global.quickTodo",
        keys: DEFAULT_QUICK_TODO_SHORTCUT,
        noteKey: "note.global.quickTodo",
        featureKey: "todos",
      },
      {
        id: "global.history",
        actionKey: "action.global.history",
        keys: "Alt+←",
        alt: "Alt+→",
        hintKey: "hint.global.history",
      },
      { id: "global.dismiss", actionKey: "action.global.dismiss", keys: "Esc" },
    ],
  },
  {
    id: "editor",
    labelKey: "scope.editor.label",
    descKey: "scope.editor.desc",
    subgroups: [
      {
        id: "editor.format",
        titleKey: "subgroup.editor.format",
        items: [
          { id: "editor.bold", actionKey: "action.editor.bold", keys: "Mod+B" },
          { id: "editor.italic", actionKey: "action.editor.italic", keys: "Mod+I" },
          { id: "editor.underline", actionKey: "action.editor.underline", keys: "Mod+U" },
          { id: "editor.strike", actionKey: "action.editor.strike", keys: "Mod+Shift+S" },
          { id: "editor.highlight", actionKey: "action.editor.highlight", keys: "Mod+M" },
          { id: "editor.inlineCode", actionKey: "action.editor.inlineCode", keys: "Mod+E" },
          { id: "editor.link", actionKey: "action.editor.link", keys: "Mod+L" },
          {
            id: "editor.inlineMath",
            actionKey: "action.editor.inlineMath",
            keys: "Mod+Shift+E",
            hintKey: "hint.editor.inlineMath",
          },
          { id: "editor.comment", actionKey: "action.editor.comment", keys: "Mod+Shift+M" },
          { id: "editor.exitMark", actionKey: "action.editor.exitMark", keys: "Esc" },
        ],
      },
      {
        id: "editor.structure",
        titleKey: "subgroup.editor.structure",
        items: [
          { id: "editor.codeBlock", actionKey: "action.editor.codeBlock", keys: "Mod+`" },
          {
            id: "editor.headingLevel",
            actionKey: "action.editor.headingLevel",
            keys: "Alt+=",
            alt: "Alt+-",
          },
          { id: "editor.indent", actionKey: "action.editor.indent", keys: "Tab" },
          { id: "editor.outdent", actionKey: "action.editor.outdent", keys: "Shift+Tab" },
          {
            id: "editor.moveListItem",
            actionKey: "action.editor.moveListItem",
            keys: "Mod+↑",
            alt: "Mod+↓",
          },
          {
            id: "editor.undoRedo",
            actionKey: "action.editor.undoRedo",
            keys: "Mod+Z",
            alt: "Mod+Shift+Z",
          },
          { id: "editor.selectAll", actionKey: "action.editor.selectAll", keys: "Mod+A" },
        ],
      },
      {
        id: "editor.triggers",
        titleKey: "subgroup.editor.triggers",
        items: [
          {
            id: "editor.slashMenu",
            actionKey: "action.editor.slashMenu",
            keys: "/",
            hintKey: "hint.editor.slashMenu",
          },
          { id: "editor.mention", actionKey: "action.editor.mention", keys: "@", alt: "[[" },
          {
            id: "editor.markdownInput",
            actionKey: "action.editor.markdownInput",
            keys: "# / - / >",
            hintKey: "hint.editor.markdownInput",
          },
        ],
      },
    ],
  },
  {
    id: "whiteboard",
    labelKey: "scope.whiteboard.label",
    descKey: "scope.whiteboard.desc",
    featureKeys: ["whiteboard"],
    subgroups: [
      {
        id: "whiteboard.canvas",
        titleKey: "subgroup.whiteboard.canvas",
        items: [
          {
            id: "whiteboard.overview",
            actionKey: "action.whiteboard.overview",
            keys: "Z",
            hintKey: "hint.whiteboard.overview",
          },
          {
            id: "whiteboard.zoom",
            actionKey: "action.whiteboard.zoom",
            keys: "Mod+=",
            alt: "Mod+-",
          },
          {
            id: "whiteboard.fit",
            actionKey: "action.whiteboard.fit",
            keys: "Shift+1",
            alt: "Shift+2",
          },
          { id: "whiteboard.zoom100", actionKey: "action.whiteboard.zoom100", keys: "Shift+0" },
          { id: "whiteboard.find", actionKey: "action.whiteboard.find", keys: "Mod+F" },
          { id: "whiteboard.delete", actionKey: "action.whiteboard.delete", keys: "Delete" },
        ],
      },
      {
        id: "whiteboard.mindmap",
        titleKey: "subgroup.whiteboard.mindmap",
        items: [
          {
            id: "whiteboard.mmChild",
            actionKey: "action.whiteboard.mmChild",
            keys: "Tab",
            alt: "Shift+Tab",
          },
          {
            id: "whiteboard.mmSibling",
            actionKey: "action.whiteboard.mmSibling",
            keys: "Enter",
            alt: "Shift+Enter",
          },
          {
            id: "whiteboard.mmDuplicate",
            actionKey: "action.whiteboard.mmDuplicate",
            keys: "Mod+D",
          },
          { id: "whiteboard.mmEdit", actionKey: "action.whiteboard.mmEdit", keys: "Space" },
          {
            id: "whiteboard.mmMove",
            actionKey: "action.whiteboard.mmMove",
            keys: "Mod+↑",
            alt: "Mod+↓",
          },
          { id: "whiteboard.mmFold", actionKey: "action.whiteboard.mmFold", keys: "Mod+." },
          {
            id: "whiteboard.mmExpandAll",
            actionKey: "action.whiteboard.mmExpandAll",
            keys: "Mod+Shift+.",
          },
          {
            id: "whiteboard.mmLevel",
            actionKey: "action.whiteboard.mmLevel",
            keys: "Alt+1-5",
            alt: "Alt+0",
          },
          {
            id: "whiteboard.mmSummary",
            actionKey: "action.whiteboard.mmSummary",
            keys: "Mod+Shift+S",
          },
          {
            id: "whiteboard.mmBoundary",
            actionKey: "action.whiteboard.mmBoundary",
            keys: "Mod+Shift+B",
          },
          { id: "whiteboard.mmLink", actionKey: "action.whiteboard.mmLink", keys: "Mod+L" },
        ],
      },
      {
        id: "whiteboard.present",
        titleKey: "subgroup.whiteboard.present",
        items: [
          {
            id: "whiteboard.presentNav",
            actionKey: "action.whiteboard.presentNav",
            keys: "←",
            alt: "→",
          },
          { id: "whiteboard.presentFull", actionKey: "action.whiteboard.presentFull", keys: "F" },
        ],
      },
    ],
  },
  {
    id: "pdf",
    labelKey: "scope.pdf.label",
    descKey: "scope.pdf.desc",
    featureKeys: ["pdfs"],
    items: [
      { id: "pdf.pageNav", actionKey: "action.pdf.pageNav", keys: "←", alt: "→" },
      { id: "pdf.historyNav", actionKey: "action.pdf.historyNav", keys: "Mod+[", alt: "Mod+]" },
      { id: "pdf.bookmark", actionKey: "action.pdf.bookmark", keys: "B" },
      {
        id: "pdf.highlightMode",
        actionKey: "action.pdf.highlightMode",
        keys: "A",
        hintKey: "hint.pdf.highlightMode",
      },
      { id: "pdf.split", actionKey: "action.pdf.split", keys: "S" },
      { id: "pdf.doublePage", actionKey: "action.pdf.doublePage", keys: "D" },
      { id: "pdf.marginNotes", actionKey: "action.pdf.marginNotes", keys: "M" },
      { id: "pdf.rotate", actionKey: "action.pdf.rotate", keys: "R" },
      {
        id: "pdf.handTool",
        actionKey: "action.pdf.handTool",
        keys: "H",
        alt: "Space",
        hintKey: "hint.pdf.handTool",
      },
      { id: "pdf.areaSelect", actionKey: "action.pdf.areaSelect", keys: "Alt+Drag" },
      { id: "pdf.saveNote", actionKey: "action.pdf.saveNote", keys: "Mod+Enter" },
    ],
  },
  {
    id: "ai-video",
    labelKey: "scope.aiVideo.label",
    descKey: "scope.aiVideo.desc",
    featureKeys: ["chat", "projects", "whiteboard"],
    subgroups: [
      {
        id: "aiVideo.chat",
        titleKey: "subgroup.aiVideo.chat",
        featureKey: "chat",
        items: [
          { id: "ai.send", actionKey: "action.ai.send", keys: "Enter", alt: "Shift+Enter" },
          {
            id: "ai.interrupt",
            actionKey: "action.ai.interrupt",
            keys: "Mod+Shift+Enter",
            hintKey: "hint.ai.interrupt",
          },
          { id: "ai.mention", actionKey: "action.ai.mention", keys: "@" },
          { id: "ai.skill", actionKey: "action.ai.skill", keys: "$", featureKey: "skills" },
        ],
      },
      {
        id: "aiVideo.video",
        titleKey: "subgroup.aiVideo.video",
        items: [
          {
            id: "video.playerPlayPause",
            actionKey: "action.video.playerPlayPause",
            keys: "Space",
            alt: "K",
            hintKey: "hint.video.playerPlayPause",
          },
          {
            id: "video.playerSeek",
            actionKey: "action.video.playerSeek",
            keys: "←",
            alt: "→",
            hintKey: "hint.video.playerSeek",
          },
          {
            id: "video.playerControls",
            actionKey: "action.video.playerControls",
            keys: "M",
            alt: "F",
            hintKey: "hint.video.playerControls",
          },
          {
            id: "video.playPause",
            actionKey: "action.video.playPause",
            keys: "Mod+Shift+P",
            alt: "Mod+Shift+L",
            hintKey: "hint.video.playPause",
          },
          { id: "video.timestamp", actionKey: "action.video.timestamp", keys: "Mod+Shift+T" },
          {
            id: "video.screenshot",
            actionKey: "action.video.screenshot",
            keys: "Mod+Shift+S",
            hintKey: "hint.video.screenshot",
          },
        ],
      },
    ],
  },
  {
    id: "flashcards",
    labelKey: "scope.flashcards.label",
    descKey: "scope.flashcards.desc",
    featureKeys: ["review"],
    items: [
      { id: "flashcards.new", actionKey: "action.flashcards.new", keys: "N" },
      {
        id: "flashcards.reveal",
        actionKey: "action.flashcards.reveal",
        keys: "Space",
        alt: "Enter",
      },
      { id: "flashcards.choice", actionKey: "action.flashcards.choice", keys: "A-F" },
      { id: "flashcards.rate", actionKey: "action.flashcards.rate", keys: "1-4" },
      { id: "flashcards.edit", actionKey: "action.flashcards.edit", keys: "E" },
      { id: "flashcards.suspend", actionKey: "action.flashcards.suspend", keys: "S" },
      { id: "flashcards.undo", actionKey: "action.flashcards.undo", keys: "Mod+Z" },
      { id: "flashcards.exit", actionKey: "action.flashcards.exit", keys: "Esc" },
    ],
  },
  {
    id: "daily",
    labelKey: "scope.daily.label",
    descKey: "scope.daily.desc",
    items: [
      {
        id: "daily.quickAdd",
        actionKey: "action.daily.quickAdd",
        keys: "Mod+/",
        featureKey: "todos",
      },
      {
        id: "daily.todosFocusNav",
        actionKey: "action.daily.todosFocusNav",
        keys: "J",
        alt: "K",
        featureKey: "todos",
      },
      {
        id: "daily.todosToggle",
        actionKey: "action.daily.todosToggle",
        keys: "Space",
        featureKey: "todos",
      },
      {
        id: "daily.todosOpen",
        actionKey: "action.daily.todosOpen",
        keys: "Enter",
        featureKey: "todos",
      },
      {
        id: "daily.todosPriority",
        actionKey: "action.daily.todosPriority",
        keys: "1-3",
        alt: "0",
        featureKey: "todos",
      },
      {
        id: "daily.todosReschedule",
        actionKey: "action.daily.todosReschedule",
        keys: "T",
        alt: "D",
        featureKey: "todos",
      },
      {
        id: "daily.todosBatch",
        actionKey: "action.daily.todosBatch",
        keys: "X",
        featureKey: "todos",
      },
      {
        id: "daily.todosQuickAdd",
        actionKey: "action.daily.todosQuickAdd",
        keys: "N",
        featureKey: "todos",
      },
      {
        id: "daily.scheduleView",
        actionKey: "action.daily.scheduleView",
        keys: "M",
        alt: "W / A",
        featureKey: "schedule",
      },
      {
        id: "daily.scheduleToday",
        actionKey: "action.daily.scheduleToday",
        keys: "T",
        featureKey: "schedule",
      },
      {
        id: "daily.scheduleStep",
        actionKey: "action.daily.scheduleStep",
        keys: "[",
        alt: "]",
        featureKey: "schedule",
      },
      {
        id: "daily.scheduleNew",
        actionKey: "action.daily.scheduleNew",
        keys: "C",
        featureKey: "schedule",
      },
      {
        id: "daily.schedulePanels",
        actionKey: "action.daily.schedulePanels",
        keys: "P",
        alt: "L",
        featureKey: "schedule",
      },
      {
        id: "daily.scheduleDelete",
        actionKey: "action.daily.scheduleDelete",
        keys: "Backspace",
        featureKey: "schedule",
      },
      {
        id: "daily.diarySearch",
        actionKey: "action.daily.diarySearch",
        keys: "/",
        featureKey: "diary",
      },
      {
        id: "daily.diaryWrite",
        actionKey: "action.daily.diaryWrite",
        keys: "AnyLetter",
        featureKey: "diary",
      },
      {
        id: "daily.pomodoroPreset",
        actionKey: "action.daily.pomodoroPreset",
        keys: "1-9",
        featureKey: "pomodoro",
      },
      {
        id: "daily.pomodoroToggle",
        actionKey: "action.daily.pomodoroToggle",
        keys: "Space",
        featureKey: "pomodoro",
      },
      {
        id: "daily.pomodoroImmersive",
        actionKey: "action.daily.pomodoroImmersive",
        keys: "I",
        featureKey: "pomodoro",
      },
      {
        id: "daily.walkNext",
        actionKey: "action.daily.walkNext",
        keys: "Space",
        featureKey: "walk",
      },
      {
        id: "daily.walkHistory",
        actionKey: "action.daily.walkHistory",
        keys: "←",
        alt: "→",
        featureKey: "walk",
      },
      {
        id: "daily.dbRowNav",
        actionKey: "action.daily.dbRowNav",
        keys: "K",
        alt: "J",
        featureKey: "databases",
      },
      { id: "daily.mdSource", actionKey: "action.daily.mdSource", keys: "Mod+/" },
      { id: "daily.mdSaveOpen", actionKey: "action.daily.mdSaveOpen", keys: "Mod+S", alt: "Mod+O" },
    ],
  },
];

const PAGE_SCOPE_MAP: Record<string, ShortcutScopeId> = {
  cards: "editor",
  "card-detail": "editor",
  articles: "editor",
  "article-detail": "editor",
  projects: "editor",
  "project-detail": "editor",
  diary: "editor",
  whiteboard: "whiteboard",
  "whiteboard-detail": "whiteboard",
  "whiteboard-content": "whiteboard",
  pdfs: "pdf",
  "pdf-detail": "pdf",
  "ebook-detail": "pdf",
  review: "flashcards",
  chat: "ai-video",
  "vibe-learning": "ai-video",
  "vibe-learning-detail": "ai-video",
  "media-notes": "ai-video",
  "video-note-detail": "ai-video",
  "audio-note-detail": "ai-video",
  todos: "daily",
  schedule: "daily",
  pomodoro: "daily",
  walk: "daily",
  databases: "daily",
  "database-detail": "daily",
};

export function scopeForPageKey(pageKey?: string | null): ShortcutScopeId | null {
  if (!pageKey) return null;
  return PAGE_SCOPE_MAP[pageKey] ?? null;
}

export function scopeEntries(scope: ShortcutScopeDef): ShortcutEntry[] {
  if (scope.items) return [...scope.items];
  return (scope.subgroups ?? []).flatMap(sg => [...sg.items]);
}

/** 按当前已启用功能过滤可见分组与条目 */
export function visibleShortcutScopes(
  isEnabled: (key: string) => boolean,
  quickTodoCombo = DEFAULT_QUICK_TODO_SHORTCUT
): ShortcutScopeDef[] {
  const resolve = (entry: ShortcutEntry) =>
    entry.id === "global.quickTodo" ? { ...entry, keys: quickTodoCombo } : entry;
  const out: ShortcutScopeDef[] = [];
  for (const scope of SHORTCUT_SCOPES) {
    if (scope.featureKeys && !scope.featureKeys.some(isEnabled)) continue;
    if (scope.subgroups) {
      const subgroups = scope.subgroups
        .filter(sg => !sg.featureKey || isEnabled(sg.featureKey))
        .map(sg => ({
          ...sg,
          items: sg.items
            .filter(item => !item.featureKey || isEnabled(item.featureKey))
            .map(resolve),
        }))
        .filter(sg => sg.items.length > 0);
      if (subgroups.length > 0) out.push({ ...scope, subgroups });
    } else if (scope.items) {
      const items = scope.items
        .filter(item => !item.featureKey || isEnabled(item.featureKey))
        .map(resolve);
      if (items.length > 0) out.push({ ...scope, items });
    }
  }
  return out;
}

const NAMED_KEYS: Record<string, string> = {
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  " ": "Space",
  Escape: "Esc",
  Backspace: "Delete",
  Delete: "Delete",
  Enter: "Enter",
  Tab: "Tab",
};

const CODE_KEYS: Record<string, string> = {
  Slash: "/",
  Comma: ",",
  Period: ".",
  Backquote: "`",
  Equal: "=",
  Minus: "-",
  BracketLeft: "[",
  BracketRight: "]",
};

/** 将浏览器 KeyboardEvent 规范化为注册表里的组合键字符串，供按键反查使用 */
export function comboFromKeyboardEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean
): string | null {
  if (
    event.key === "Meta" ||
    event.key === "Control" ||
    event.key === "Alt" ||
    event.key === "Shift"
  ) {
    return null;
  }
  const hasMod = mac ? event.metaKey : event.ctrlKey;
  const digit = /^Digit(\d)$/.exec(event.code)?.[1];
  const mappedCode = CODE_KEYS[event.code];

  let key: string;
  if (NAMED_KEYS[event.key]) {
    key = NAMED_KEYS[event.key];
  } else if (event.key === "?" && !hasMod && !event.altKey) {
    key = "?";
  } else if (mappedCode && (hasMod || event.altKey)) {
    key = mappedCode;
  } else if (digit && (hasMod || event.altKey || event.shiftKey)) {
    key = digit;
  } else if (event.key.length === 1) {
    key = event.key.toUpperCase();
  } else {
    key = event.key;
  }

  const parts: string[] = [];
  if (hasMod) parts.push("Mod");
  if (event.altKey) parts.push("Alt");
  // 单个字符键上的 Shift 多半是在打字（如 @、$、?），仅在有修饰键、功能键或数字键时记录 Shift
  if (event.shiftKey && (parts.length > 0 || key.length > 1 || Boolean(digit))) {
    parts.push("Shift");
  }
  return [...parts, key].join("+");
}

/** 支持精确匹配以及数字区间（1-4、1-9、Alt+1-5）和字母区间（A-F） */
export function keyPatternMatches(pattern: string, combo: string): boolean {
  if (!pattern || !combo) return false;
  if (pattern === "AnyLetter" || pattern.includes(" / ") || pattern.includes("+Drag")) return false;
  const p = pattern.toUpperCase();
  const c = combo.toUpperCase();
  if (p === c) return true;

  const numRange = /^(.*?)(\d)-(\d)$/.exec(p);
  if (numRange) {
    const [, prefix, start, end] = numRange;
    if (!c.startsWith(prefix)) return false;
    const tail = c.slice(prefix.length);
    return /^\d$/.test(tail) && tail >= start && tail <= end;
  }

  const alphaRange = /^([A-Z])-([A-Z])$/.exec(p);
  if (alphaRange && c.length === 1) {
    return c >= alphaRange[1] && c <= alphaRange[2];
  }

  return false;
}

export function entryMatchesCombo(entry: ShortcutEntry, combo: string): boolean {
  return (
    keyPatternMatches(entry.keys, combo) ||
    (entry.alt !== undefined && keyPatternMatches(entry.alt, combo))
  );
}

export function formatKeyToken(
  token: string,
  mac: boolean,
  labels: { space: string; drag: string; anyLetter: string }
): string {
  switch (token) {
    case "Mod":
      return mac ? "⌘" : "Ctrl";
    case "Alt":
      return mac ? "⌥" : "Alt";
    case "Shift":
      return mac ? "⇧" : "Shift";
    case "Enter":
      return mac ? "↵" : "Enter";
    case "Space":
      return labels.space;
    case "Delete":
      return mac ? "⌫" : "Del";
    case "Drag":
      return labels.drag;
    case "AnyLetter":
      return labels.anyLetter;
    default:
      return token;
  }
}

/** 把快捷键表达式拆分为可供键帽组件渲染的序列组（兼容 `# / - / >` 这类多选触发符） */
export function splitKeyGroups(combo: string): string[][] {
  if (combo.includes(" / ")) {
    return combo.split(" / ").map(token => [token]);
  }
  return [combo.split("+")];
}

/** 紧凑文字形态（供按钮提示、aria-label 使用，如 `⌘?` 或 `Ctrl+?`） */
export function formatShortcutLabel(combo: string, mac: boolean): string {
  if (combo === "Mod+Shift+/") return mac ? "⌘?" : "Ctrl+?";
  const parts = combo
    .split("+")
    .map(token => formatKeyToken(token, mac, { space: "Space", drag: "Drag", anyLetter: "A-Z" }));
  return mac ? parts.join("") : parts.join("+");
}

/** 判定按键是否应触发「快捷键速查浮层」：Mod+Shift+/ 全场景生效；单键 ? 仅非编辑态生效 */
export function isShortcutsOverlayTrigger(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "code"
    | "metaKey"
    | "ctrlKey"
    | "altKey"
    | "shiftKey"
    | "isComposing"
    | "defaultPrevented"
  >,
  mac: boolean,
  inEditableTarget: boolean
): boolean {
  if (event.isComposing || event.defaultPrevented || event.altKey) return false;
  const hasMod = mac ? event.metaKey : event.ctrlKey;
  const otherMod = mac ? event.ctrlKey : event.metaKey;
  if (otherMod) return false;

  if (
    hasMod &&
    event.shiftKey &&
    (event.code === "Slash" || event.key === "?" || event.key === "/")
  ) {
    return true;
  }
  if (!hasMod && !inEditableTarget && event.key === "?") {
    return true;
  }
  return false;
}

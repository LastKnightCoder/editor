import type { Descendant } from "slate";
import { createContent, getContentById, replaceContent } from "@/commands/content";
import { createVLNote } from "@/commands/vibe-learning";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  assertMaterialActionActive,
  type MaterialActionScope,
} from "@/services/material-action-scope";
import type { VLNote } from "@/types/vibe-learning";
import { formatVLCitationLocation, type VLCitationTarget } from "@/utils/vlCitation";
import { getContentLength } from "@/utils/helper";
import type { VLCitationElement } from "@/editor-extensions/vl-citation/types";

export interface ReadingSelectionSnapshot {
  text: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
}

export interface ReadingExcerptPayload {
  resourceId: number;
  resourceName: string;
  text: string;
  startLine?: number;
  endLine?: number;
  startOffset?: number;
  endOffset?: number;
  timeMs?: number;
  page?: number;
  annotationId?: number;
  note?: string;
  imageUrl?: string;
}

export type ExcerptTargetOption =
  | { kind: "default" }
  | { kind: "note"; noteId: number }
  | { kind: "new" };

export type ReadingExcerptHandler = (
  excerpt: ReadingExcerptPayload,
  target: ExcerptTargetOption,
  scope?: MaterialActionScope
) => Promise<boolean> | boolean;

/** 构造带 :vlref 行内角标的 Slate 引用块节点，并在末尾附带一个空段落便于紧接着写感悟。 */
export function buildExcerptSlateNodes(params: {
  text: string;
  citation: VLCitationTarget;
  note?: string;
  imageUrl?: string;
}): Descendant[] {
  const { text, citation, note, imageUrl } = params;
  const paragraphs = text
    .split(/\r?\n+/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
  const safeParagraphs = paragraphs.length > 0 ? paragraphs : text.trim() ? [text.trim()] : [];

  const loc = formatVLCitationLocation(citation);
  const cleanName = citation.resourceName?.replace(/\.[^.]+$/, "");
  const shortLabel = cleanName
    ? loc
      ? `${cleanName.slice(0, 12)}${cleanName.length > 12 ? "…" : ""} · ${loc}`
      : `${cleanName.slice(0, 14)}${cleanName.length > 14 ? "…" : ""}`
    : loc
      ? `#${citation.resourceId} · ${loc}`
      : `#${citation.resourceId}`;

  const previewSource = safeParagraphs[0] || note?.trim() || shortLabel;
  const citationNode: VLCitationElement = {
    type: "vl-citation",
    ...(citation.databaseName ? { databaseName: citation.databaseName } : {}),
    ...(typeof citation.projectId === "number" ? { projectId: citation.projectId } : {}),
    resourceId: citation.resourceId,
    ...(citation.resourceName ? { resourceName: citation.resourceName } : {}),
    ...(typeof citation.startLine === "number" ? { startLine: citation.startLine } : {}),
    ...(typeof citation.endLine === "number" ? { endLine: citation.endLine } : {}),
    ...(typeof citation.startOffset === "number" ? { startOffset: citation.startOffset } : {}),
    ...(typeof citation.endOffset === "number" ? { endOffset: citation.endOffset } : {}),
    ...(typeof citation.timeMs === "number" ? { timeMs: citation.timeMs } : {}),
    ...(typeof citation.page === "number" ? { page: citation.page } : {}),
    ...(typeof citation.annotationId === "number" ? { annotationId: citation.annotationId } : {}),
    label: shortLabel,
    previewText: previewSource.slice(0, 80),
    children: [{ type: "formatted", text: "" }],
  };

  const blocks: Descendant[] = [];

  if (imageUrl) {
    blocks.push({
      type: "image",
      url: imageUrl,
      children: [{ type: "formatted", text: "" }],
    } as Descendant);
  }

  if (safeParagraphs.length > 0) {
    const blockquoteChildren: Descendant[] = safeParagraphs.map((paragraph, idx) => {
      const isLast = idx === safeParagraphs.length - 1;
      if (!isLast) {
        return {
          type: "paragraph",
          children: [{ type: "formatted", text: paragraph }],
        } as Descendant;
      }
      return {
        type: "paragraph",
        children: [
          { type: "formatted", text: `${paragraph} ` },
          citationNode,
          { type: "formatted", text: "" },
        ],
      } as Descendant;
    });
    blocks.push({
      type: "blockquote",
      children: blockquoteChildren,
    } as Descendant);
  } else {
    blocks.push({
      type: "paragraph",
      children: [{ type: "formatted", text: "" }, citationNode, { type: "formatted", text: "" }],
    } as Descendant);
  }

  if (note?.trim()) {
    blocks.push({
      type: "paragraph",
      children: [{ type: "formatted", text: note.trim() }],
    } as Descendant);
  }

  blocks.push({
    type: "paragraph",
    children: [{ type: "formatted", text: "" }],
  } as Descendant);

  return blocks;
}

function isTrailingEmptyParagraph(node: Descendant | undefined): boolean {
  if (!node || typeof node !== "object" || !("type" in node) || node.type !== "paragraph") {
    return false;
  }
  const children = "children" in node && Array.isArray(node.children) ? node.children : [];
  return (
    children.length === 1 &&
    typeof children[0] === "object" &&
    children[0] !== null &&
    "text" in children[0] &&
    children[0].text === ""
  );
}

function deriveNewExcerptNoteTitle(defaultTitle: string, existingNotes: VLNote[]): string {
  const existingTitles = new Set(existingNotes.map(note => note.title.trim()));
  if (!existingTitles.has(defaultTitle)) return defaultTitle;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${defaultTitle} ${index}`;
    if (!existingTitles.has(candidate)) return candidate;
  }
  return `${defaultTitle} ${Date.now()}`;
}

export async function appendExcerptToNotebookNote(params: {
  mainDbName: string;
  projectId: number;
  notes: VLNote[];
  target: ExcerptTargetOption;
  preferredNoteId?: number | null;
  defaultTitle: string;
  excerpt: ReadingExcerptPayload;
  scope?: MaterialActionScope;
}): Promise<{ note: VLNote; created: boolean }> {
  const { mainDbName, projectId, notes, target, preferredNoteId, defaultTitle, excerpt } = params;
  const assertActive = () => {
    if (params.scope) assertMaterialActionActive(params.scope);
  };
  assertActive();
  if (
    params.scope &&
    params.scope.databaseName.replace(/\.db$/, "") !== mainDbName.replace(/\.db$/, "")
  ) {
    throw new Error("摘录来源与目标笔记不在同一资料库");
  }
  const citation: VLCitationTarget = {
    databaseName: mainDbName.replace(/\.db$/, ""),
    projectId,
    resourceId: excerpt.resourceId,
    resourceName: excerpt.resourceName,
    startLine: excerpt.startLine,
    endLine: excerpt.endLine,
    startOffset: excerpt.startOffset,
    endOffset: excerpt.endOffset,
    timeMs: excerpt.timeMs,
    page: excerpt.page,
    annotationId: excerpt.annotationId,
    previewText: excerpt.text.slice(0, 80),
  };
  const excerptNodes = buildExcerptSlateNodes({
    text: excerpt.text,
    citation,
    note: excerpt.note,
    imageUrl: excerpt.imageUrl,
  });

  const editableNotes = notes.filter(note => note.type === "note" && note.contentId > 0);
  let resolvedTarget: VLNote | undefined;
  if (target.kind === "note") {
    resolvedTarget = editableNotes.find(note => note.id === target.noteId);
  } else if (target.kind === "default") {
    if (typeof preferredNoteId === "number") {
      resolvedTarget = editableNotes.find(note => note.id === preferredNoteId);
    }
    if (!resolvedTarget) {
      resolvedTarget = editableNotes.find(note => note.title.trim() === defaultTitle.trim());
    }
  }

  const dbCommands = bindDatabaseCommands(
    { createContent, getContentById, replaceContent, createVLNote },
    params.scope ?? { databaseName: mainDbName }
  );

  if (resolvedTarget) {
    const existing = await dbCommands.getContentById(resolvedTarget.contentId);
    assertActive();
    if (existing && Array.isArray(existing.content)) {
      const baseNodes = [...existing.content];
      while (baseNodes.length > 0 && isTrailingEmptyParagraph(baseNodes[baseNodes.length - 1])) {
        baseNodes.pop();
      }
      const nextNodes = [...baseNodes, ...excerptNodes];
      const updated = await dbCommands.replaceContent(
        resolvedTarget.contentId,
        { nodes: nextNodes },
        existing.revision
      );
      assertActive();
      if (!updated) {
        throw new Error("Failed to append excerpt to existing note");
      }
      return { note: resolvedTarget, created: false };
    }
  }

  const title =
    target.kind === "new" ? deriveNewExcerptNoteTitle(defaultTitle, editableNotes) : defaultTitle;
  const contentId = await dbCommands.createContent(excerptNodes, getContentLength(excerptNodes));
  assertActive();
  if (!contentId) {
    throw new Error("Failed to create excerpt note content");
  }
  const createdNote = await dbCommands.createVLNote({
    projectId,
    contentId,
    title,
    type: "note",
  });
  assertActive();
  return { note: createdNote, created: true };
}

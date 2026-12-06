/**
 * 对话内容存为 Notebook 产物笔记的统一写入路径：
 * UI「存为 Notebook 笔记」按钮与工具 `vibe_learning_save_note` 共用，
 * 保证两边都按当前项目资料范围清洗 `:vlref` 引用，并记录对话到产物的 `saved_from` 谱系。
 */

import { createContent } from "@/commands";
import { recordLineage } from "@/commands/lineage";
import { createVLNote } from "@/commands/vibe-learning";
import { bindDatabaseCommands } from "@/services/command-context";
import type { ToolExecutionContext } from "@/types";
import type { VLNote, VLNoteType } from "@/types/vibe-learning";
import { getContentLength, importFromMarkdown } from "@/utils";
import { sanitizeVLCitationsInMarkdown, stripVLCitationDirectives } from "@/utils/vlCitation";

export interface SaveNotebookMarkdownNoteParams {
  projectId: number;
  mainDbName: string;
  title: string;
  markdown: string;
  type: VLNoteType;
  allowedResourceIds: number[];
  chatId?: string | null;
  commandContext?: ToolExecutionContext;
}

export async function saveNotebookMarkdownNote(
  params: SaveNotebookMarkdownNoteParams
): Promise<VLNote | null> {
  const {
    projectId,
    mainDbName,
    title,
    markdown,
    type,
    allowedResourceIds,
    chatId,
    commandContext,
  } = params;

  const trimmed = markdown.trim();
  if (!trimmed) return null;

  const cleaned =
    type === "mindmap"
      ? stripVLCitationDirectives(trimmed)
      : sanitizeVLCitationsInMarkdown(trimmed, {
          databaseName: mainDbName,
          projectId,
          allowedResourceIds,
        });
  if (!cleaned.trim()) return null;

  const nodes = importFromMarkdown(cleaned);
  const commands = bindDatabaseCommands(
    { createContent, createVLNote, recordLineage },
    { ...commandContext, databaseName: mainDbName }
  );
  const contentId = await commands.createContent(nodes, getContentLength(nodes));
  if (!contentId) return null;

  const note = await commands.createVLNote({ projectId, contentId, title, type });
  if (chatId) {
    await commands.recordLineage({
      src: { kind: "chat-session", id: chatId },
      dst: { kind: "vl-note", id: note.id },
      relation: "saved_from",
    });
  }
  return note;
}

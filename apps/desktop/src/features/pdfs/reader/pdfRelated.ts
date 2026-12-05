/**
 * 单篇 PDF 的「关联」数据与直接创建 / 关联动作：
 * - 查询聚合：关联对话 / 关联文档（卡片、文章、项目文档）/ 关联白板；
 * - 所有新建动作直接生成真实实体并写入 entity_lineage，立即在右侧 ContentDock / WhiteboardDock 打开，
 *   无私域草稿表、无需二次手动转换。
 */

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@tau/ui";
import { getPdfRelated } from "@/commands/pdf";
import { createScopedCard } from "@/commands/card";
import { createArticle } from "@/commands/article";
import { recordLineage } from "@/commands/lineage";
import { defaultCardEventBus } from "@/utils/event-bus/card-event-bus";
import { openContentInDock } from "@/features/content-dock/openInDock";
import { openWhiteboardInDock } from "@/features/whiteboards/openInDock";
import { useWhiteboardMutations } from "@/features/whiteboards/queries";
import { openChatSessionInDock } from "@/services/active-page-chat-context";
import { useDatabaseCommands, useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import useSettingStore from "@/stores/useSettingStore";
import { queryClient as appQueryClient } from "@/queryClient";
import type { EntityCandidate, PdfRelatedItems, ProjectItem } from "@/types";

const EMPTY_DOC_CONTENT = [
  { type: "paragraph" as const, children: [{ type: "formatted" as const, text: "" }] },
];

export const pdfRelatedQueryKey = (databaseName: string, pdfId: number) =>
  ["pdf-related", databaseName, pdfId] as const;

export function invalidatePdfRelated(databaseName: string, pdfId: number): void {
  void appQueryClient.invalidateQueries({
    queryKey: pdfRelatedQueryKey(databaseName, pdfId),
  });
}

const EMPTY_RELATED: PdfRelatedItems = {
  chats: [],
  documents: [],
  whiteboards: [],
};

export function usePdfRelatedItems(pdfId: number) {
  const databaseName = useSettingStore(s => s.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands({ getPdfRelated }, databaseName);
  const query = useQuery({
    queryKey: [...pdfRelatedQueryKey(databaseName, pdfId), connectionId],
    queryFn: () => commands.getPdfRelated(pdfId),
    enabled: Number.isSafeInteger(pdfId) && pdfId > 0,
    staleTime: 10_000,
  });
  return {
    related: query.data ?? EMPTY_RELATED,
    loading: query.isLoading,
    refetch: query.refetch,
  };
}

export function usePdfRelatedActions(pdfId: number, pdfTitle: string) {
  const databaseName = useSettingStore(s => s.setting.database.active);
  const queryClient = useQueryClient();
  const whiteboardMutations = useWhiteboardMutations();
  const connectionId = useDatabaseConnectionId(databaseName);
  const scope = useMemo(
    () => captureMaterialActionScope({ databaseName, connectionId }),
    [databaseName, connectionId]
  );
  const commands = useMemo(
    () =>
      bindDatabaseCommands(
        {
          createScopedCard,
          createArticle,
          recordLineage,
          createWhiteboard: whiteboardMutations.create,
        },
        scope
      ),
    [scope, whiteboardMutations]
  );
  const available = useCallback(() => isMaterialActionActive(scope), [scope]);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: pdfRelatedQueryKey(databaseName, pdfId) });
  }, [queryClient, databaseName, pdfId]);

  const openChat = useCallback(
    (chatId: string) => {
      openChatSessionInDock(chatId, databaseName);
    },
    [databaseName]
  );

  const openDocument = useCallback((kind: "card" | "article" | "project-item", id: number) => {
    void openContentInDock({ kind, id }).catch(error => {
      toast.error(error instanceof Error ? error.message : "打开文档失败");
    });
  }, []);

  const openWhiteboard = useCallback((whiteboardId: number) => {
    void openWhiteboardInDock(whiteboardId).catch(error => {
      toast.error(error instanceof Error ? error.message : "打开白板失败");
    });
  }, []);

  const createAndOpenCard = useCallback(async () => {
    if (!available()) return;
    try {
      const card = await commands.createScopedCard(databaseName, {
        content: EMPTY_DOC_CONTENT,
        count: 0,
        tags: [],
        isTop: false,
      });
      if (available()) defaultCardEventBus.createEditor().publishCardEvent("card:created", card);
      await commands.recordLineage({
        src: { kind: "pdf", id: pdfId },
        dst: { kind: "card", id: card.id },
        relation: "derived",
      });
      refresh();
      if (available()) await openContentInDock({ kind: "card", id: card.id }, { available });
    } catch (error) {
      if (available()) toast.error(error instanceof Error ? error.message : "新建卡片失败");
    }
  }, [databaseName, pdfId, refresh, commands, available]);

  const createAndOpenArticle = useCallback(async () => {
    if (!available()) return;
    try {
      const article = await commands.createArticle({
        title: `${pdfTitle} 笔记`,
        author: "",
        content: EMPTY_DOC_CONTENT,
        tags: [],
        links: [],
        bannerBg: "",
        isTop: false,
        isDelete: false,
        count: 0,
      });
      await commands.recordLineage({
        src: { kind: "pdf", id: pdfId },
        dst: { kind: "article", id: article.id },
        relation: "derived",
      });
      refresh();
      if (available()) await openContentInDock({ kind: "article", id: article.id }, { available });
    } catch (error) {
      if (available()) toast.error(error instanceof Error ? error.message : "新建文章失败");
    }
  }, [pdfId, pdfTitle, refresh, commands, available]);

  const onProjectDocCreated = useCallback(
    async (item: ProjectItem | null) => {
      if (!item) return;
      await commands.recordLineage({
        src: { kind: "pdf", id: pdfId },
        dst: { kind: "project-item", id: item.id },
        relation: "derived",
      });
      refresh();
      try {
        if (available())
          await openContentInDock({ kind: "project-item", id: item.id }, { available });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "打开项目文档失败");
      }
    },
    [pdfId, refresh, commands, available]
  );

  const linkExistingDocs = useCallback(
    async (picked: EntityCandidate[]) => {
      if (!available()) return;
      const normalized: Array<{ kind: "card" | "article" | "project-item"; id: number }> = [];
      for (const item of picked) {
        if (item.kind === "card" || item.kind === "article") {
          normalized.push({ kind: item.kind, id: item.id });
        } else if (item.kind === "project_item") {
          normalized.push({ kind: "project-item", id: item.id });
        }
      }
      if (normalized.length === 0) return;
      for (const item of normalized) {
        await commands.recordLineage({
          src: { kind: "pdf", id: pdfId },
          dst: { kind: item.kind, id: item.id },
          relation: "derived",
        });
      }
      refresh();
      const first = normalized[0];
      try {
        if (available()) await openContentInDock({ kind: first.kind, id: first.id }, { available });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "打开文档失败");
      }
    },
    [pdfId, refresh, commands, available]
  );

  const createAndOpenWhiteboard = useCallback(async () => {
    if (!available()) return;
    try {
      const board = await commands.createWhiteboard({
        title: `${pdfTitle} 白板`,
        description: "",
        tags: [],
      });
      await commands.recordLineage({
        src: { kind: "pdf", id: pdfId },
        dst: { kind: "whiteboard", id: board.id },
        relation: "derived",
      });
      refresh();
      if (available()) await openWhiteboardInDock(board.id, { available });
    } catch (error) {
      if (available()) toast.error(error instanceof Error ? error.message : "新建白板失败");
    }
  }, [pdfId, pdfTitle, refresh, commands, available]);

  const linkExistingWhiteboards = useCallback(
    async (picked: EntityCandidate[]) => {
      if (!available()) return;
      const valid = picked.filter(c => c.kind === "white_board");
      if (valid.length === 0) return;
      for (const item of valid) {
        await commands.recordLineage({
          src: { kind: "pdf", id: pdfId },
          dst: { kind: "whiteboard", id: item.id },
          relation: "derived",
        });
      }
      refresh();
      try {
        if (available()) await openWhiteboardInDock(valid[0].id, { available });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "打开白板失败");
      }
    },
    [pdfId, refresh, commands, available]
  );

  return {
    openChat,
    openDocument,
    openWhiteboard,
    createAndOpenCard,
    createAndOpenArticle,
    onProjectDocCreated,
    linkExistingDocs,
    createAndOpenWhiteboard,
    linkExistingWhiteboards,
    refresh,
  };
}

import { useProjectsI18n } from "@/features/projects/i18n";
import { useVideoDeleteImpact } from "@/features/video-note-share/components/VideoDeleteImpact";
import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "@tau/ui";
import { produce } from "immer";

import { ContentDocumentImageExportModal } from "@/components/ContentExportModal/ContentDocumentImageExportModal";
import EditTitleModal from "@/components/EditTitleModal";
import EpubExportModal from "@/components/EpubExportModal";
import PresentationMode from "@/components/PresentationMode";
import { PdfExportModal } from "@/components/PdfExportModal";
import useFlashcardCreation from "@/features/flashcards/hooks/useFlashcardCreation";
import useProjectWebLinkMeta from "@/hooks/useProjectWebLinkMeta";
import useSettingStore from "@/stores/useSettingStore";
import { usePage } from "@/page/PageProvider";
import {
  getProjectItemById,
  openProjectItemInNewWindow,
  removeChildProjectItem,
  removeRootProjectItem,
  updateProjectItem,
  updateProjectItemMetadata,
  updateWebLink,
} from "@/commands";
import { useWhiteboardMutations } from "@/features/whiteboards/queries";
import {
  copyMarkdownToClipboard,
  copyWechatHtmlToClipboard,
  defaultProjectItemEventBus,
} from "@/utils";
import { EProjectItemType, ProjectItem, type PdfExportOptions } from "@/types";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import { useProjectContext } from "../../ProjectContext";
import { exportContentAsWord, exportContentAsMarkdown } from "@/services/content-transfer";
import { useProjectItemDialog } from "./ProjectItemDialog";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";

const actionCommands = {
  getProjectItemById,
  removeChildProjectItem,
  removeRootProjectItem,
  updateProjectItem,
  updateProjectItemMetadata,
  updateWebLink,
};

export interface UseProjectItemMoreActionsOptions {
  projectId: number;
  projectItem?: ProjectItem;
  parentProjectItemId: number;
  isRoot?: boolean;
  activeItemId?: number;
  scopeId?: string;
  onProjectItemChange?: (projectItem: ProjectItem) => void;
  refreshProject?: () => void;
  reloadTree?: (options?: { silent?: boolean }) => void | Promise<void>;
  getTitleHandle?: () => {
    setValue?: (value: string) => void;
    setContentEditable?: (editable: boolean) => void;
  } | null;
  onRequestInlineTitleEdit?: () => void;
}

export const useProjectItemMoreActions = (
  options: UseProjectItemMoreActionsOptions
): {
  canRetarget: boolean;
  handleMoreMenuClick: (key: string) => Promise<void>;
  moreActionModals: ReactNode;
} => {
  const {
    projectId,
    projectItem,
    parentProjectItemId,
    isRoot = false,
    activeItemId,
    scopeId,
    onProjectItemChange,
    refreshProject,
    reloadTree,
    getTitleHandle,
    onRequestInlineTitleEdit,
  } = options;
  const { t } = useProjectsI18n();
  const { requestDocumentAction } = useProjectContext();
  const databaseName = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(actionCommands, databaseName);
  const currentScope = () =>
    useSettingStore.getState().setting.database.active.replace(/\.db$/, "") ===
      databaseName.replace(/\.db$/, "") &&
    (!connectionId || getDatabaseConnection(databaseName)?.connectionId === connectionId);

  const imageDialog = useProjectItemDialog();
  const epubDialog = useProjectItemDialog();
  const pdfDialog = useProjectItemDialog();
  const editDialog = useProjectItemDialog();
  const removeDialog = useProjectItemDialog();
  const { open: exportModalOpen, setOpen: setExportModalOpen } = imageDialog;
  const { open: epubExportModalOpen, setOpen: setEpubExportModalOpen } = epubDialog;
  const { open: pdfExportModalOpen, setOpen: setPdfExportModalOpen } = pdfDialog;
  const { open: editTitleModalOpen, setOpen: setEditTitleModalOpen } = editDialog;
  const { open: removeConfirmOpen, setOpen: setRemoveConfirmOpen } = removeDialog;
  const videoDelete = useVideoDeleteImpact(
    removeConfirmOpen && projectItem ? { kind: "project-item", id: projectItem.id } : null
  );
  const formScope = `${databaseName.replace(/\.db$/, "")}:${scopeId ?? `${projectId}:${parentProjectItemId}:${isRoot}:${projectItem?.id ?? 0}`}`;
  const pdfOptions = useRef(new Map<string, PdfExportOptions>());
  const [isPresentation, setIsPresentation] = useState(false);

  const { navigator } = usePage();
  const projectItemEventBus = useMemo(() => defaultProjectItemEventBus.createEditor(), []);
  const whiteboardMutations = useWhiteboardMutations();

  const {
    title: projectItemTitle,
    url: displayWebviewUrl,
    linkId: webLinkId,
  } = useProjectWebLinkMeta(projectItem);

  const publishProjectItemUpdate = (nextProjectItem: ProjectItem) => {
    if (!currentScope()) return;
    onProjectItemChange?.(nextProjectItem);
    projectItemEventBus.publishProjectItemEvent("project-item:updated", nextProjectItem);
  };

  const flashcard = useFlashcardCreation({
    getContent: () => projectItem?.content || [],
    getReference: () => ({
      refType: "content",
      contentId: projectItem?.contentId || 0,
      title: projectItem?.title || "项目文档参考",
    }),
  });

  const handleRemoveProjectItem = useMemoizedFn(() => {
    if (!projectItem) return;
    console.info("[project-item-delete] confirmation.open", {
      databaseName,
      projectId,
      itemId: projectItem.id,
      parentId: isRoot ? 0 : parentProjectItemId,
      itemType: projectItem.projectItemType,
      refType: projectItem.refType,
      refId: projectItem.refId,
    });
    setRemoveConfirmOpen(true);
  });
  useEffect(() => {
    if (!removeConfirmOpen) return;
    const context = {
      databaseName,
      projectId,
      itemId: projectItem?.id,
      parentId: isRoot ? 0 : parentProjectItemId,
    };
    if (videoDelete.error)
      console.error("[project-item-delete] confirmation.check.failed", context, videoDelete.error);
    else if (videoDelete.ready) console.info("[project-item-delete] confirmation.ready", context);
  }, [
    removeConfirmOpen,
    videoDelete.ready,
    videoDelete.error,
    databaseName,
    projectId,
    projectItem?.id,
    isRoot,
    parentProjectItemId,
  ]);
  const handleRemoveProjectItemConfirm = useMemoizedFn(async () => {
    const startedAt = Date.now();
    const context = {
      databaseName,
      projectId,
      itemId: projectItem?.id,
      parentId: isRoot ? 0 : parentProjectItemId,
      itemType: projectItem?.projectItemType,
      refType: projectItem?.refType,
      refId: projectItem?.refId,
    };
    let stage = "remove-item";
    let removed = false;
    console.info("[project-item-delete] execute.start", context);
    try {
      if (!projectItem || (!isRoot && !parentProjectItemId))
        throw new Error(t("delete.targetChanged"));
      const result = isRoot
        ? await commands.removeRootProjectItem(projectId, projectItem.id)
        : await commands.removeChildProjectItem(projectId, parentProjectItemId, projectItem.id);
      if (!result) throw new Error(t("delete.targetChanged"));
      removed = true;
      console.info("[project-item-delete] mutation.done", {
        ...context,
        elapsedMs: Date.now() - startedAt,
      });
      if (!currentScope()) return;
      stage = "refresh-tree";
      if (isRoot) await refreshProject?.();
      else {
        const parent = result[0];
        if (parent && "projectItemType" in parent) {
          publishProjectItemUpdate(parent);
        }
      }
      await reloadTree?.({ silent: true });
      if (currentScope() && activeItemId === projectItem.id) {
        stage = "navigate";
        navigator.push("project-detail", { id: projectId, itemId: undefined });
      }
      console.info("[project-item-delete] completed", {
        ...context,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      console.error(
        "[project-item-delete] failed",
        { ...context, stage, removed, elapsedMs: Date.now() - startedAt },
        error
      );
      if (currentScope()) toast.error(t(removed ? "delete.refreshFailed" : "delete.failed"));
      if (!removed) throw error;
    }
  });

  const handleEditTitleConfirm = useMemoizedFn(async (result: { title: string }) => {
    if (!projectItem) {
      setEditTitleModalOpen(false);
      return;
    }

    const textContent = result.title.trim();
    if (!textContent) {
      setEditTitleModalOpen(false);
      return;
    }

    let nextTitle = textContent;
    if (projectItem.projectItemType === EProjectItemType.WebView) {
      if (webLinkId) {
        commands
          .updateWebLink({
            id: webLinkId,
            title: textContent,
          })
          .catch(err => console.error("更新网页标题失败:", err));
      } else if (displayWebviewUrl) {
        nextTitle = `${textContent} [${displayWebviewUrl}]`;
      }
    }

    if (nextTitle !== projectItem.title) {
      const updatedProjectItem = await commands.updateProjectItemMetadata({
        id: projectItem.id,
        title: nextTitle,
      });
      if (updatedProjectItem) {
        publishProjectItemUpdate(updatedProjectItem);
        getTitleHandle?.()?.setValue?.(
          projectItem.projectItemType === EProjectItemType.WebView ? textContent : nextTitle
        );
      }
    }

    setEditTitleModalOpen(false);
  });

  const handleMoreMenuClick = useMemoizedFn(async (key: string) => {
    if (!projectItem) return;

    if (key === "immersive-mode" || key === "collaboration" || key === "public-share") {
      requestDocumentAction?.({
        itemId: projectItem.id,
        type:
          key === "immersive-mode"
            ? "immersive"
            : key === "collaboration"
              ? "collaboration"
              : "public-share",
      });
    } else if (key === "to-card") {
      const freshProjectItem = await commands.getProjectItemById(projectItem.id);
      if (!freshProjectItem) return;
      const { createCardFromProjectItem } = await import("@/commands");
      const createdCard = await bindDatabaseCommands(
        { createCardFromProjectItem },
        { databaseName, connectionId }
      ).createCardFromProjectItem(freshProjectItem.id);
      const nextProjectItem = produce(freshProjectItem, draft => {
        draft.refId = createdCard.id;
        draft.refType = "card";
      });
      const updatedProjectItem = await commands.updateProjectItem(nextProjectItem);
      if (!updatedProjectItem) return;
      publishProjectItemUpdate(updatedProjectItem);
      const { defaultCardEventBus } = await import("@/utils");
      defaultCardEventBus.createEditor().publishCardEvent("card:created", createdCard);
      toast.success(t("card.created"));
    } else if (key === "to-white-board") {
      if (
        projectItem.projectItemType !== EProjectItemType.Whiteboard ||
        !projectItem.whiteboardContentId
      ) {
        return;
      }
      if (projectItem.refType === "white-board") return;
      try {
        const createdWhiteboard = await bindDatabaseCommands(whiteboardMutations, {
          databaseName,
          connectionId,
        }).create({
          title: projectItem.title,
          description: projectItem.title,
          tags: [],
        });
        const nextProjectItem = produce(projectItem, draft => {
          draft.refId = createdWhiteboard.id;
          draft.refType = "white-board";
        });
        const updatedProjectItem = await commands.updateProjectItem(nextProjectItem);
        if (!updatedProjectItem) return;
        publishProjectItemUpdate(updatedProjectItem);
        toast.success(t("board.created"));
      } catch (e) {
        console.error(e);
        toast.error(t("board.createFailed"));
      }
    } else if (key === "remove") {
      await handleRemoveProjectItem();
    } else if (key === "copy-markdown") {
      await copyMarkdownToClipboard(projectItem.content, toast, projectItem.contentId);
    } else if (key === "copy-wechat") {
      await copyWechatHtmlToClipboard(projectItem.content, toast, projectItem.contentId);
    } else if (key === "export-markdown" || key === "export-word") {
      const save = key === "export-word" ? exportContentAsWord : exportContentAsMarkdown;
      await save({
        title: projectItem.title,
        content: projectItem.content,
        contentId: projectItem.contentId,
      });
    } else if (key === "export-image") {
      setExportModalOpen(true);
    } else if (key === "export-epub") {
      setEpubExportModalOpen(true);
    } else if (key === "export-pdf") {
      setPdfExportModalOpen(true);
    } else if (key === "edit-title") {
      if (onRequestInlineTitleEdit) {
        onRequestInlineTitleEdit();
      } else {
        setEditTitleModalOpen(true);
      }
    } else if (key === "presentation-mode") {
      if (projectItem.projectItemType !== EProjectItemType.Document) return;
      setIsPresentation(true);
    } else if (key === "open-in-new-window") {
      openProjectItemInNewWindow(databaseName, projectItem.id);
    } else if (key === "open-in-new-tab") {
      if (projectItem.projectItemType === EProjectItemType.WebView) {
        if (displayWebviewUrl) {
          navigator.push("webview", { url: displayWebviewUrl });
        } else {
          toast.error(t("url.failed"));
        }
      } else {
        navigator.push("project-detail", { id: projectId, itemId: projectItem.id });
      }
    } else if (key === "manual-flashcard") {
      flashcard.openManualFlashcard();
    } else if (key === "ai-flashcard") {
      flashcard.openAiFlashcard();
    }
  });

  const moreActionModals = (
    <>
      <ConfirmDialog
        onAfterClose={removeDialog.afterClose}
        open={removeConfirmOpen}
        onOpenChange={open => {
          console.info("[project-item-delete] confirmation.changed", {
            databaseName,
            projectId,
            itemId: projectItem?.id,
            open,
          });
          setRemoveConfirmOpen(open);
        }}
        title={t("delete.nodeTitle")}
        description={
          <>
            {t("delete.nodeDescription")}
            {videoDelete.description}
          </>
        }
        confirmDisabled={!videoDelete.ready}
        danger
        confirmText={t("confirm")}
        onConfirm={handleRemoveProjectItemConfirm}
      />
      <EditTitleModal
        onAfterClose={editDialog.afterClose}
        open={editTitleModalOpen}
        onCancel={() => setEditTitleModalOpen(false)}
        onConfirm={handleEditTitleConfirm}
        initialTitle={
          projectItem?.projectItemType === EProjectItemType.WebView
            ? projectItemTitle
            : projectItem?.title || ""
        }
        modalTitle={t("edit.title")}
        modalDescription={t("edit.description")}
        placeholder={t("edit.placeholder")}
      />

      {isPresentation &&
        projectItem &&
        projectItem.projectItemType === EProjectItemType.Document && (
          <PresentationMode
            content={projectItem.content}
            onExit={() => {
              setIsPresentation(false);
            }}
          />
        )}

      <ContentDocumentImageExportModal
        key={`image:${formScope}`}
        onAfterClose={imageDialog.afterClose}
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        source={
          projectItem && {
            contentId: projectItem.contentId,
            sourceType: "project-item",
            sourceId: projectItem.id,
          }
        }
        title={projectItem?.title || "项目文档"}
      />
      <EpubExportModal
        onAfterClose={epubDialog.afterClose}
        contentId={projectItem?.contentId}
        open={epubExportModalOpen}
        onClose={() => setEpubExportModalOpen(false)}
        content={projectItem?.content || []}
        title={projectItem?.title || "项目文档"}
      />
      <PdfExportModal
        key={`pdf:${formScope}`}
        initialOptions={pdfOptions.current.get(formScope)}
        onOptionsChange={options => pdfOptions.current.set(formScope, options)}
        onAfterClose={pdfDialog.afterClose}
        contentId={projectItem?.contentId}
        visible={pdfExportModalOpen}
        onClose={() => setPdfExportModalOpen(false)}
        content={projectItem?.content || []}
        title={projectItem?.title || "项目文档"}
      />
    </>
  );

  return {
    canRetarget:
      !isPresentation &&
      ![imageDialog, epubDialog, pdfDialog, editDialog, removeDialog].some(
        dialog => dialog.retained
      ),
    handleMoreMenuClick,
    moreActionModals,
  };
};

export default useProjectItemMoreActions;

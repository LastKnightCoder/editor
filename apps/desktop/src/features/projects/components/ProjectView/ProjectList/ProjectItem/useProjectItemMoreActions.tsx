import { useProjectsI18n } from "@/features/projects/i18n";
import { useVideoDeleteImpact } from "@/features/video-note-share/components/VideoDeleteImpact";
import { ReactNode, useMemo, useState } from "react";
import { ConfirmDialog } from "@tau/ui";
import { usePluginMenuEntries, type MenuEntryList } from "../../shared/menuEntries";
import { produce } from "immer";

import { ContentDocumentImageExportModal } from "@/components/ContentExportModal/ContentDocumentImageExportModal";
import EditTitleModal from "@/components/EditTitleModal";
import EpubExportModal from "@/components/EpubExportModal";
import PresentationMode from "@/components/PresentationMode";
import { PdfExportModal } from "@/components/PdfExportModal";
import useFlashcardCreation from "@/features/flashcards/hooks/useFlashcardCreation";
import { useFeatureEnabled } from "@/app/featureQueries";
import useProjectWebLinkMeta from "@/hooks/useProjectWebLinkMeta";
import useSettingStore from "@/stores/useSettingStore";
import { usePage } from "@/page/PageProvider";
import {
  getProjectItemById,
  openProjectItemInNewWindow,
  removeChildProjectItem,
  removeRootProjectItem,
  updateProjectItem,
  updateWebLink,
} from "@/commands";
import { useWhiteboardMutations } from "@/features/whiteboards/queries";
import {
  copyMarkdownToClipboard,
  copyWechatHtmlToClipboard,
  defaultProjectItemEventBus,
} from "@/utils";
import { EProjectItemType, ProjectItem } from "@/types";
import { useMemoizedFn } from "ahooks";
import useContentShared from "@/hooks/useContentShared";
import { getProjectItemMoreMenuItems, projectItemActionTarget } from "./projectItemMoreMenuItems";
import { toast } from "@tau/ui";
import { useProjectContext } from "../../ProjectContext";
import { exportContentAsWord, exportContentAsMarkdown } from "@/services/content-transfer";

interface UseProjectItemMoreActionsOptions {
  projectId: number;
  projectItem?: ProjectItem;
  parentProjectItemId: number;
  isRoot?: boolean;
  activeItemId?: number;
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
  moreMenuItems: MenuEntryList;
  handleMoreMenuClick: (key: string) => void;
  moreActionModals: ReactNode;
} => {
  const {
    projectId,
    projectItem,
    parentProjectItemId,
    isRoot = false,
    activeItemId,
    onProjectItemChange,
    refreshProject,
    reloadTree,
    getTitleHandle,
    onRequestInlineTitleEdit,
  } = options;
  const { t } = useProjectsI18n();
  const { requestDocumentAction } = useProjectContext();

  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [epubExportModalOpen, setEpubExportModalOpen] = useState(false);
  const [pdfExportModalOpen, setPdfExportModalOpen] = useState(false);
  const [editTitleModalOpen, setEditTitleModalOpen] = useState(false);
  const [isPresentation, setIsPresentation] = useState(false);

  const { navigator } = usePage();
  const projectItemEventBus = useMemo(() => defaultProjectItemEventBus.createEditor(), []);
  const whiteboardMutations = useWhiteboardMutations();

  const {
    title: projectItemTitle,
    url: displayWebviewUrl,
    linkId: webLinkId,
  } = useProjectWebLinkMeta(projectItem);

  const shared = useContentShared(projectItem?.contentId);
  const flashcardsEnabled = useFeatureEnabled("review");
  const builtinMenuItems: MenuEntryList = useMemo(
    () => getProjectItemMoreMenuItems(t, projectItem, shared, flashcardsEnabled),
    [projectItem?.projectItemType, projectItem?.refType, shared, flashcardsEnabled, t]
  );
  const pluginEntries = usePluginMenuEntries(projectItemActionTarget(projectItem));
  const moreMenuItems = pluginEntries.insert(builtinMenuItems);

  const publishProjectItemUpdate = useMemoizedFn((nextProjectItem: ProjectItem) => {
    onProjectItemChange?.(nextProjectItem);
    projectItemEventBus.publishProjectItemEvent("project-item:updated", nextProjectItem);
  });

  const flashcard = useFlashcardCreation({
    getContent: () => projectItem?.content || [],
    getReference: () => ({
      refType: "content",
      contentId: projectItem?.contentId || 0,
      title: projectItem?.title || "项目文档参考",
    }),
  });

  const [removeConfirmOpen, setRemoveConfirmOpen] = useState(false);
  const videoDelete = useVideoDeleteImpact(
    removeConfirmOpen && projectItem ? { kind: "project-item", id: projectItem.id } : null
  );
  const handleRemoveProjectItem = useMemoizedFn(() => {
    if (!projectItem) return;
    setRemoveConfirmOpen(true);
  });
  const handleRemoveProjectItemConfirm = useMemoizedFn(async () => {
    if (!projectItem) return;
    {
      {
        if (isRoot) {
          await removeRootProjectItem(projectId, projectItem.id);
          refreshProject?.();
        } else if (parentProjectItemId) {
          const [parentProjectItem] = await removeChildProjectItem(
            projectId,
            parentProjectItemId,
            projectItem.id
          );
          if (parentProjectItem) {
            publishProjectItemUpdate(parentProjectItem);
          }
        }
        await reloadTree?.({ silent: true });
        if (activeItemId === projectItem.id) {
          navigator.push("project-detail", {
            id: projectId,
            itemId: undefined,
          });
        }
      }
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
        updateWebLink({
          id: webLinkId,
          title: textContent,
        }).catch(err => console.error("更新网页标题失败:", err));
      } else if (displayWebviewUrl) {
        nextTitle = `${textContent} [${displayWebviewUrl}]`;
      }
    }

    if (nextTitle !== projectItem.title) {
      const updatedProjectItem = await updateProjectItem({
        ...projectItem,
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

    if (pluginEntries.select(key)) return;

    if (key === "immersive-mode" || key === "collaboration") {
      requestDocumentAction?.({
        itemId: projectItem.id,
        type: key === "immersive-mode" ? "immersive" : "collaboration",
      });
    } else if (key === "to-card") {
      const freshProjectItem = await getProjectItemById(projectItem.id);
      if (!freshProjectItem) return;
      const { createCardFromProjectItem } = await import("@/commands");
      const createdCard = await createCardFromProjectItem(freshProjectItem.id);
      const nextProjectItem = produce(freshProjectItem, draft => {
        draft.refId = createdCard.id;
        draft.refType = "card";
      });
      const updatedProjectItem = await updateProjectItem(nextProjectItem);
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
        const createdWhiteboard = await whiteboardMutations.create({
          title: projectItem.title,
          description: projectItem.title,
          tags: [],
        });
        const nextProjectItem = produce(projectItem, draft => {
          draft.refId = createdWhiteboard.id;
          draft.refType = "white-board";
        });
        const updatedProjectItem = await updateProjectItem(nextProjectItem);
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
      const databaseName = useSettingStore.getState().setting.database.active;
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
        open={removeConfirmOpen}
        onOpenChange={setRemoveConfirmOpen}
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
        onConfirm={async () => {
          setRemoveConfirmOpen(false);
          await handleRemoveProjectItemConfirm();
        }}
      />
      <EditTitleModal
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
        contentId={projectItem?.contentId}
        open={epubExportModalOpen}
        onClose={() => setEpubExportModalOpen(false)}
        content={projectItem?.content || []}
        title={projectItem?.title || "项目文档"}
      />
      <PdfExportModal
        contentId={projectItem?.contentId}
        visible={pdfExportModalOpen}
        onClose={() => setPdfExportModalOpen(false)}
        content={projectItem?.content || []}
        title={projectItem?.title || "项目文档"}
      />
    </>
  );

  return {
    moreMenuItems,
    handleMoreMenuClick,
    moreActionModals,
  };
};

export default useProjectItemMoreActions;

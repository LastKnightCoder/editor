import { useProjectsI18n } from "@/features/projects/i18n";
import { useContext, useEffect, useState, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Network, House, ListTree, Plus } from "lucide-react";
import { ChevronDown } from "lucide-react";
import { WHITEBOARD_DOCUMENT_VERSION } from "@tau/whiteboard";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "@/constants";
import { ProjectTreeRows } from "./ProjectTreeRows";
import { ProjectReviewContext } from "../../../review/ProjectReviewContext";
import { If } from "@tau/ui";
import { ResizableAndHideableSidebar as ResizeableAndHideableSidebar } from "@tau/ui";

import {
  CreateProjectItem,
  EProjectItemType,
  ICard,
  Project as IProject,
  Whiteboard,
  IndexType,
  SearchResult,
} from "@/types";
import { useLocalStorageState, useMemoizedFn } from "ahooks";
import useUploadResource from "@/hooks/useUploadResource";
import ContentSelectorModal from "@/components/ContentSelectorModal";
import SelectWhiteboardModal from "@/components/SelectWhiteboardModal";
import useAddRefCard from "./ProjectItem/useAddRefCard.ts";
import useAddRefWhiteboard from "./useAddRefWhiteboard.ts";
import useAddRefPdf from "./ProjectItem/useAddRefPdf";
import { useProjectItemModalStates } from "../shared/hooks/useProjectItemModalStates";
import { useWebLinkHandlers } from "../shared/hooks/useWebLinkHandlers";
import { useVideoHandlers } from "../shared/hooks/useVideoHandlers";
import { usePdfHandlers, createProjectItemFromPdf } from "../shared/hooks/usePdfHandlers";
import {
  VIDEO_PLUGIN_MENU_PREFIX,
  buildAddMenuItems,
  projectContentLinkSource,
} from "../shared/constants/menuItems";
import { useAudioNoteAdd } from "../shared/useAudioNoteAdd";
import { useAudioProviders } from "@/hooks/useAudioProviders";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { renderMenuEntries } from "../shared/menuEntries";
import { ModalKey } from "../shared/constants/modalKeys";
import { LinkProjectContentDialog } from "../shared/LinkProjectContentDialog";
import {
  getFileBaseName,
  selectFile,
  getProjectById,
  getWhiteboardById,
  createEmptyVideoNote,
  createWhiteboardContent,
  addRootProjectItem,
  addChildProjectItem,
  createDataTable,
  getProjectItemById,
} from "@/commands";
import {
  useProjectDetail,
  useProjectsList,
  useProjectRefCards,
  useProjectRefWhiteboards,
} from "@/features/projects/queries";
import { collectAncestorItemIds, isSameNumberSet } from "@/utils/projectTree";
import { importLocalPdf } from "../shared/utils/bookImport";
import useSettingStore from "@/stores/useSettingStore";
import OnlineVideoSelectModal from "@/components/OnlineVideoSelectModal";
import RemoteVideoSelectModal from "@/components/RemoteVideoSelectModal";
import RemotePdfSelectModal from "@/components/RemotePdfSelectModal";
import WebViewSelectModal, { type WebViewSelectResult } from "@/components/WebViewSelectModal";
import { SelectPdfDialog } from "@/features/pdfs/components/SelectPdfDialog";
import { useCreatePdfRecord } from "@/features/pdfs/queries";
import ProjectMindMapView from "./ProjectMindMapView";
import { useProjectTreeData } from "./useProjectTreeData";
import { useProjectContext } from "../ProjectContext";
import { usePage } from "@/page/PageProvider";
import { selectTreeCollapsed, useProjectTreeStore } from "@/features/projects/projectTreeStore";
import { useProjectTreeExpandedStore } from "@/features/projects/projectTreeExpandedStore";
import { toast, Tooltip, Menu } from "@tau/ui";
import { useTransferStore } from "@/app/transferStore";

const Project = () => {
  const uploadResource = useUploadResource();
  const { t } = useProjectsI18n();
  const { projectId: id, itemId } = useProjectContext();
  const reviewTree = useContext(ProjectReviewContext);
  const { navigator } = usePage();
  const { setting } = useSettingStore(state => ({ setting: state.setting }));
  const databaseName = setting.database.active;
  // 收起/展开入口在标题栏面包屑（ProjectDetailView），此处只读
  const hideSidebar = useProjectTreeStore(selectTreeCollapsed);
  const [sidebarWidth, setSidebarWidth] = useLocalStorageState("project-list-sidebar-width", {
    defaultValue: 300,
  });
  const { containerWidth } = useProjectContext();
  const sidebarMaxWidth = containerWidth !== undefined ? Math.max(200, containerWidth - 300) : 900;
  const queryClient = useQueryClient();
  const { project } = useProjectDetail(Number(id));
  const { projects: allProjects } = useProjectsList();
  const { cards } = useProjectRefCards();
  const { whiteboards } = useProjectRefWhiteboards();
  const createPdf = useCreatePdfRecord();
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [linkSourceType, setLinkSourceType] = useState<"article" | "document" | null>(null);
  const [addingParentProjectItemId, setAddingParentProjectItemId] = useState<number | undefined>(
    undefined
  );
  const [sidebarView, setSidebarView] = useLocalStorageState<"tree" | "mindmap">(
    `project-sidebar-view:${databaseName}:${id}`,
    {
      defaultValue: "tree",
    }
  );
  const [mindMapState, setMindMapState] = useLocalStorageState<{
    pan?: { x: number; y: number };
    zoom?: number;
  }>(`project-mindmap-state:${databaseName}:${id}`, {
    defaultValue: {},
  });
  const mindMapViewportSaveTimerRef = useRef<number | null>(null);
  const pendingMindMapViewportRef = useRef<{
    pan: { x: number; y: number };
    zoom: number;
  } | null>(null);

  const { modalStates, openModal, closeModal } = useProjectItemModalStates();
  const { createWebLinkRecord, handleSelectWebviewFile } = useWebLinkHandlers({
    uploadResource,
  });

  const handleSwitchProject = useMemoizedFn((proj: IProject) => {
    navigator.push("project-detail", { id: proj.id });
  });

  // 写缓存而非失效：调用点均已拿到最新 project，同步落缓存并经 children 指纹联动树重拉
  const applyProject = useMemoizedFn((next: IProject) => {
    queryClient.setQueryData(["projects", "detail", Number(id)], next);
  });

  const refresh = useMemoizedFn(() => {
    void queryClient.invalidateQueries({ queryKey: ["projects", "detail", Number(id)] });
  });

  const {
    treeData,
    loading: treeLoading,
    error: treeError,
    reload: reloadProjectTree,
    updateItem,
  } = useProjectTreeData(project);
  const openItem = useMemoizedFn((itemId: number) => {
    navigator.push("project-detail", { id: Number(id), itemId });
  });

  // 定位脉冲：激活文档及其祖先一次性写入展开（覆盖此前的折叠意图）。
  // 引用稳定化使"集合变化"严格等价于"定位目标或祖先链变化"——
  // 树数据刷新（reload/条目更新）不重触发，不打扰用户手动折叠的祖先
  const batchReveal = useProjectTreeExpandedStore(state => state.batchReveal);
  const computedRevealIds = useMemo(() => {
    if (itemId == null) return undefined;
    return collectAncestorItemIds(treeData, itemId);
  }, [itemId, treeData]);
  const revealRef = useRef<Set<number> | undefined>(undefined);
  const revealAncestorIds =
    computedRevealIds && revealRef.current && isSameNumberSet(computedRevealIds, revealRef.current)
      ? revealRef.current
      : computedRevealIds;
  revealRef.current = revealAncestorIds;
  useEffect(() => {
    if (revealAncestorIds && revealAncestorIds.size > 0 && itemId != null) {
      batchReveal(databaseName, [...revealAncestorIds, itemId]);
    }
  }, [revealAncestorIds, itemId, databaseName, batchReveal]);

  const saveMindMapViewport = useMemoizedFn(
    (viewport: { pan: { x: number; y: number }; zoom: number }) => {
      setMindMapState(previous => {
        if (
          previous?.pan?.x === viewport.pan.x &&
          previous?.pan?.y === viewport.pan.y &&
          previous?.zoom === viewport.zoom
        ) {
          return previous;
        }
        return viewport;
      });
    }
  );

  const handleMindMapViewportChange = useMemoizedFn(
    (viewport: { pan: { x: number; y: number }; zoom: number }) => {
      pendingMindMapViewportRef.current = viewport;
      if (mindMapViewportSaveTimerRef.current !== null) return;

      mindMapViewportSaveTimerRef.current = window.setTimeout(() => {
        mindMapViewportSaveTimerRef.current = null;
        const nextViewport = pendingMindMapViewportRef.current;
        if (nextViewport) {
          saveMindMapViewport(nextViewport);
        }
      }, 200);
    }
  );

  useEffect(() => {
    return () => {
      if (mindMapViewportSaveTimerRef.current !== null) {
        window.clearTimeout(mindMapViewportSaveTimerRef.current);
      }
    };
  }, []);

  const addProjectItemToTarget = useMemoizedFn(
    async (
      createProjectItem: CreateProjectItem,
      parentProjectItemId?: number,
      beforeId?: number
    ) => {
      if (!project) {
        throw new Error("项目尚未加载完成");
      }
      if (!parentProjectItemId) {
        const result = await addRootProjectItem(project.id, createProjectItem);
        applyProject(result[0]);
        return result;
      }
      const [, createdItem] = await addChildProjectItem(
        parentProjectItemId,
        createProjectItem,
        beforeId
      );
      const newProject = await getProjectById(project.id);
      applyProject(newProject);
      const parentProjectItem = await getProjectItemById(parentProjectItemId);
      if (parentProjectItem) {
        // 让树视图中的父节点立刻刷新 children。
        reloadProjectTree();
      }
      return [newProject, createdItem] as [IProject, typeof createdItem];
    }
  );

  const targetAwareAddStrategy = useMemo(
    () => ({
      addProjectItem: async (createItem: CreateProjectItem, options?: { quiet?: boolean }) => {
        if (!project) {
          toast.error(t("loading.project"));
          return null;
        }
        const [newProject, projectItem] = await addProjectItemToTarget(
          createItem,
          addingParentProjectItemId
        );
        if (projectItem && !options?.quiet) {
          navigator.push("project-detail", { id: newProject.id, itemId: projectItem.id });
        }
        setAddingParentProjectItemId(undefined);
        return projectItem;
      },
      addChildItem: async (parentId: number, createItem: CreateProjectItem, beforeId?: number) => {
        const [, created] = await addProjectItemToTarget(createItem, parentId, beforeId);
        if (!created) throw new Error(t("video.createFailed"));
        return created;
      },
    }),
    [addProjectItemToTarget, addingParentProjectItemId, navigator, project, t]
  );

  const { providers: videoProviders } = useVideoProviders();
  const { providers: audioProviders } = useAudioProviders();
  const addMenuItems = useMemo(
    () => buildAddMenuItems(t, videoProviders, audioProviders),
    [videoProviders, audioProviders, t]
  );
  const audioAdd = useAudioNoteAdd();
  const [videoSourceId, setVideoSourceId] = useState<string | null>(null);
  const { handleOnlineVideoConfirm, handleRemoteVideoConfirm, onlineVideoBatch } = useVideoHandlers(
    {
      closeModal,
      strategy: targetAwareAddStrategy,
    }
  );

  const { handleRemotePdfConfirm, handleSelectPdfConfirm } = usePdfHandlers({
    closeModal,
    strategy: targetAwareAddStrategy,
  });

  const handleWebviewConfirm = useMemoizedFn(async (result: WebViewSelectResult) => {
    if (!project) {
      toast.error(t("loading.project"));
      return;
    }

    try {
      const webLink = await createWebLinkRecord(result.title, result.url, result.sourceType);

      const createProjectItem: CreateProjectItem = {
        title: webLink.title,
        content: [],
        children: [],
        refType: "web-link",
        refId: webLink.id,
        projectItemType: EProjectItemType.WebView,
        count: 0,
        whiteboardContentId: 0,
      };

      const [newProject, item] = await addProjectItemToTarget(
        createProjectItem,
        addingParentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: newProject.id, itemId: item.id });
      }
      setAddingParentProjectItemId(undefined);
      closeModal(ModalKey.Webview);
      toast.success(t("web.added"));
    } catch (error) {
      console.error("添加网页失败:", error);
      toast.error(t("web.failed"));
    }
  });

  const {
    onOk: onCardOk,
    onCancel: onCardCancel,
    selectCardModalOpen,
    openSelectCardModal,
    excludeCardIds,
  } = useAddRefCard(cards, Number(id));

  const initialCardContents = useMemo(() => {
    return cards.map(card => ({
      id: card.id,
      contentId: card.contentId,
      type: "card" as IndexType,
      title: "",
      content: card.content,
      source: "fts" as "fts" | "vec-document",
      updateTime: card.update_time,
    }));
  }, [cards]);

  const handleCardSelect = async (selectedResults: SearchResult | SearchResult[]) => {
    const results = Array.isArray(selectedResults) ? selectedResults : [selectedResults];
    const selectedCardIds = results.map(result => result.id);
    const newSelectedCards = selectedCardIds
      .map(id => cards.find(card => card.id === id))
      .filter((card): card is ICard => !!card);

    if (addingParentProjectItemId && newSelectedCards[0]) {
      if (!project) return;
      const selectCard = newSelectedCards[0];
      const [, item] = await addProjectItemToTarget(
        {
          title: "新文档",
          content: selectCard.content,
          children: [],
          refType: "card",
          refId: selectCard.id,
          projectItemType: EProjectItemType.Document,
          count: 0,
          whiteboardContentId: 0,
        },
        addingParentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: project.id, itemId: item.id });
      }
      setAddingParentProjectItemId(undefined);
      onCardCancel();
      return;
    }

    const res = await onCardOk(newSelectedCards);
    if (res && res[0]) {
      applyProject(res[0] as IProject);
    }
  };

  const {
    selectedWhiteboards,
    onChange: onWhiteboardChange,
    onOk: onWhiteboardOk,
    onCancel: onWhiteboardCancel,
    selectWhiteboardModalOpen,
    openSelectWhiteboardModal,
    excludeWhiteboardIds,
    multiple,
  } = useAddRefWhiteboard(whiteboards, Number(id));

  const handleOnSelectWhiteboardOk = useMemoizedFn(async (whiteboards: Whiteboard[]) => {
    if (addingParentProjectItemId && whiteboards[0]) {
      if (!project) return;
      const fullWhiteboard = await getWhiteboardById(whiteboards[0].id);
      if (!fullWhiteboard || fullWhiteboard.whiteboardContentIds.length === 0) {
        toast.error(t("board.readFailed", { title: whiteboards[0].title }));
        return;
      }
      const [, item] = await addProjectItemToTarget(
        {
          title: fullWhiteboard.title,
          content: [],
          whiteboardContentId: fullWhiteboard.whiteboardContentIds[0],
          children: [],
          refType: "white-board",
          refId: fullWhiteboard.id,
          projectItemType: EProjectItemType.Whiteboard,
          count: 0,
        },
        addingParentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: project.id, itemId: item.id });
      }
      setAddingParentProjectItemId(undefined);
      onWhiteboardCancel();
      return;
    }

    const res = await onWhiteboardOk(whiteboards);
    if (res && res[0]) {
      applyProject(res[0] as IProject);
    }
  });

  const {
    selectPdfModalOpen,
    openSelectPdfModal,
    onConfirm: onSelectPdfConfirm,
    onCancel: onSelectPdfCancel,
    excludePdfIds,
  } = useAddRefPdf({
    modalStates,
    openModal,
    closeModal,
    onConfirm: handleSelectPdfConfirm,
  });

  const handleAddMenuClick = useMemoizedFn(async (key: string, parentProjectItemId?: number) => {
    if (!project) return;
    if (key === "add-project-item") {
      const createProjectItem: CreateProjectItem = {
        title: "新文档",
        content: [
          {
            type: "paragraph",
            children: [{ type: "formatted", text: "" }],
          },
        ],
        children: [],
        refType: "",
        refId: 0,
        projectItemType: EProjectItemType.Document,
        count: 0,
        whiteboardContentId: 0,
      };
      const [newProject, item] = await addProjectItemToTarget(
        createProjectItem,
        parentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: newProject.id, itemId: item.id });
      }
    } else if (key === "add-white-board-project-item") {
      const whiteboardContent = await createWhiteboardContent({
        name: "新白板",
        imgUrl: "",
        data: {
          children: [],
          viewPort: {
            zoom: 1,
            minX: 0,
            minY: 0,
            width: 0,
            height: 0,
          },
          selection: {
            selectArea: null,
            selectedElements: [],
          },
          presentationSequences: [],
          version: WHITEBOARD_DOCUMENT_VERSION,
        },
      });
      const createProjectItem: CreateProjectItem = {
        title: "新白板",
        content: [],
        whiteboardContentId: whiteboardContent.id,
        children: [],
        refType: "",
        refId: 0,
        projectItemType: EProjectItemType.Whiteboard,
        count: 0,
      };
      const [newProject, item] = await addProjectItemToTarget(
        createProjectItem,
        parentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: newProject.id, itemId: item.id });
      }
    } else if (key === "add-local-video-note-project-item") {
      // 选择视频文件
      const filePath = await selectFile({
        properties: ["openFile"],
        filters: [
          {
            name: "Video",
            extensions: ["mp4", "mov", "avi", "mkv", "flv", "wmv", "webm"],
          },
        ],
      });
      if (!filePath) return;
      const item = await createEmptyVideoNote({
        type: "local",
        filePath: filePath[0],
      });
      if (!item) {
        toast.error(t("video.createFailed"));
        return;
      }
      const fileName = await getFileBaseName(filePath[0], true);
      const createProjectItem: CreateProjectItem = {
        title: fileName,
        content: [],
        children: [],
        refType: "video-note",
        refId: item.id,
        projectItemType: EProjectItemType.VideoNote,
        count: 0,
        whiteboardContentId: 0,
      };
      const [newProject, projectItem] = await addProjectItemToTarget(
        createProjectItem,
        parentProjectItemId
      );
      if (projectItem) {
        navigator.push("project-detail", { id: newProject.id, itemId: projectItem.id });
      }
    } else if (
      await audioAdd.handle(key, async createProjectItem => {
        const [newProject, projectItem] = await addProjectItemToTarget(
          createProjectItem,
          parentProjectItemId
        );
        if (projectItem) {
          navigator.push("project-detail", { id: newProject.id, itemId: projectItem.id });
        }
      })
    ) {
      // 音频的本地 / 远程 / 插件入口
    } else if (key === "add-remote-video-note-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openModal(ModalKey.WebVideo);
    } else if (key.startsWith(VIDEO_PLUGIN_MENU_PREFIX)) {
      setAddingParentProjectItemId(parentProjectItemId);
      setVideoSourceId(key.slice(VIDEO_PLUGIN_MENU_PREFIX.length));
      openModal(ModalKey.OnlineVideo);
    } else if (key === "add-webview-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openModal(ModalKey.Webview);
    } else if (key === "add-table-project-item") {
      const dataTable = await createDataTable({
        columns: DEFAULT_COLUMNS,
        rows: DEFAULT_ROWS,
        activeViewId: null,
      });
      const createProjectItem: CreateProjectItem = {
        title: "新表格",
        content: [],
        children: [],
        refType: "data-table",
        refId: dataTable.id,
        projectItemType: EProjectItemType.TableView,
        count: 0,
        whiteboardContentId: 0,
      };
      const [newProject, item] = await addProjectItemToTarget(
        createProjectItem,
        parentProjectItemId
      );
      if (item) {
        navigator.push("project-detail", { id: newProject.id, itemId: item.id });
      }
    } else if (key === "add-local-pdf-project-item") {
      try {
        const fileInfo = await importLocalPdf();
        if (!fileInfo) return;
        const pdf = await createPdf({
          fileName: fileInfo.fileName,
          filePath: fileInfo.filePath,
          isLocal: true,
          remoteUrl: "",
          tags: [],
          category: "",
        });
        const [, item] = await addProjectItemToTarget(
          createProjectItemFromPdf(pdf),
          parentProjectItemId
        );
        if (item) {
          navigator.push("project-detail", { id: project.id, itemId: item.id });
        }
        toast.success(t("pdf.localAdded"));
      } catch (error) {
        console.error("添加本地 PDF 失败:", error);
        toast.error(t("pdf.localFailed"));
      }
    } else if (key === "add-remote-pdf-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openModal(ModalKey.RemotePdf);
    } else if (key === "link-pdf-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openSelectPdfModal();
    } else if (projectContentLinkSource(key)) {
      setAddingParentProjectItemId(parentProjectItemId);
      setLinkSourceType(projectContentLinkSource(key));
    } else if (key === "link-card-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openSelectCardModal();
    } else if (key === "link-white-board-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openSelectWhiteboardModal();
    } else if (key === "import-markdown") {
      useTransferStore.getState().openImportWizard({
        target: "project",
        projectId: project.id,
        parentItemId: parentProjectItemId,
      });
    }
  });

  if (!project) return null;

  return (
    <>
      <ResizeableAndHideableSidebar
        width={sidebarWidth ?? 300}
        onWidthChange={setSidebarWidth}
        open={!hideSidebar}
        sidebarPosition="left"
        maxWidth={sidebarMaxWidth}
        disableResize={hideSidebar}
        showDivider
        className="h-full"
      >
        <div className="box-border flex h-full flex-col border-b-16 border-transparent px-4 pb-0">
          <div className="flex h-[60px] flex-none items-center justify-between pr-3 pl-[9px]">
            <div className="flex min-w-0 items-center overflow-hidden text-ellipsis whitespace-nowrap">
              <button
                type="button"
                aria-label={t("back")}
                className="hover:bg-hover flex size-[30px] shrink-0 items-center justify-center rounded-full transition-colors"
                onClick={() => {
                  navigator.push("projects");
                }}
              >
                <House className="size-4" strokeWidth={1.75} />
              </button>
              <div className="flex flex-1 items-center gap-1 overflow-hidden">
                <Menu
                  open={projectMenuOpen}
                  onOpenChange={setProjectMenuOpen}
                  trigger={
                    <button
                      type="button"
                      className="hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left transition-all"
                    >
                      <span className="truncate">{project.title}</span>
                      <ChevronDown
                        size={16}
                        className={`text-ink-1 transition-transform duration-200 ${
                          projectMenuOpen ? "rotate-180" : ""
                        }`}
                      />
                    </button>
                  }
                >
                  {allProjects.map(proj => (
                    <Menu.Item
                      key={proj.id}
                      onSelect={() => handleSwitchProject(proj)}
                      className={
                        proj.id === project.id ? "text-accent-text font-medium" : undefined
                      }
                    >
                      {proj.title}
                    </Menu.Item>
                  ))}
                </Menu>
                {reviewTree?.button}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Tooltip content={t(sidebarView === "tree" ? "tree.toMindMap" : "tree.toTree")}>
                <div
                  className={"mr-1 cursor-pointer transition-colors"}
                  onClick={() => setSidebarView(sidebarView === "tree" ? "mindmap" : "tree")}
                >
                  {sidebarView === "tree" ? (
                    <ListTree className="size-4" strokeWidth={1.75} />
                  ) : (
                    <Network className="size-4" strokeWidth={1.75} />
                  )}
                </div>
              </Tooltip>
              <Menu
                trigger={
                  <div className="cursor-pointer">
                    <Plus className="size-4" strokeWidth={1.75} />
                  </div>
                }
                align="end"
              >
                {renderMenuEntries(addMenuItems, key => void handleAddMenuClick(key))}
              </Menu>
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {treeError ? (
              <button type="button" onClick={() => void reloadProjectTree()}>
                {t("tree.loadFailed")} · {t("tree.retry")}
              </button>
            ) : null}
            {sidebarView === "mindmap" ? (
              treeLoading ? (
                <div className="flex h-full items-center justify-center text-sm opacity-60">
                  {t("tree.loadingMap")}
                </div>
              ) : (
                <ProjectMindMapView
                  project={project}
                  treeData={treeData}
                  activeItemId={itemId}
                  databaseName={databaseName}
                  cards={cards}
                  whiteboards={whiteboards}
                  addMenuItems={addMenuItems}
                  onAddMenuClick={handleAddMenuClick}
                  refreshProject={refresh}
                  reloadTree={reloadProjectTree}
                  initialPan={mindMapState?.pan}
                  initialZoom={mindMapState?.zoom}
                  onViewportChange={handleMindMapViewportChange}
                />
              )
            ) : (
              <>
                <If condition={project.children.length === 0}>
                  <div className="text-ink-3 flex h-full items-center justify-center text-[12.5px]">
                    {t("tree.empty")}
                  </div>
                </If>
                <ProjectTreeRows
                  projectId={project.id}
                  databaseName={databaseName}
                  treeData={treeData}
                  activeItemId={itemId}
                  activeAncestorIds={revealAncestorIds}
                  onProjectItemChange={updateItem}
                  onOpenItem={openItem}
                  cards={cards}
                  whiteboards={whiteboards}
                  refreshProject={refresh}
                  metadataError={Boolean(treeError)}
                />
              </>
            )}
          </div>
          {linkSourceType && (
            <LinkProjectContentDialog
              key={`${databaseName}:${linkSourceType}`}
              sourceType={linkSourceType}
              databaseName={databaseName}
              projectId={Number(id)}
              parentId={addingParentProjectItemId ?? 0}
              onClose={() => {
                setLinkSourceType(null);
                setAddingParentProjectItemId(undefined);
              }}
              onLinked={() => {
                refresh();
                void reloadProjectTree();
              }}
            />
          )}
          <ContentSelectorModal
            title={t("select.card")}
            open={selectCardModalOpen}
            onCancel={onCardCancel}
            onSelect={handleCardSelect}
            contentType="card"
            multiple={false}
            excludeIds={excludeCardIds}
            initialContents={initialCardContents}
          />
          <SelectWhiteboardModal
            title={t("select.board")}
            selectedWhiteboards={selectedWhiteboards}
            onChange={onWhiteboardChange}
            open={selectWhiteboardModalOpen}
            allWhiteboards={whiteboards}
            onCancel={onWhiteboardCancel}
            onOk={handleOnSelectWhiteboardOk}
            excludeWhiteboardIds={excludeWhiteboardIds}
            multiple={multiple}
          />
          <RemoteVideoSelectModal
            open={modalStates.webVideo}
            onCancel={() => closeModal(ModalKey.WebVideo)}
            onConfirm={handleRemoteVideoConfirm}
          />
          <RemotePdfSelectModal
            open={modalStates.remotePdf}
            onCancel={() => closeModal(ModalKey.RemotePdf)}
            onConfirm={handleRemotePdfConfirm}
          />
          <WebViewSelectModal
            open={modalStates.webview}
            onCancel={() => closeModal(ModalKey.Webview)}
            onSelectFile={handleSelectWebviewFile}
            onConfirm={handleWebviewConfirm}
          />
          {audioAdd.modals}
          {videoSourceId && (
            <OnlineVideoSelectModal
              providerId={videoSourceId}
              open={modalStates.onlineVideo}
              onCancel={() => closeModal(ModalKey.OnlineVideo)}
              onConfirm={handleOnlineVideoConfirm}
              batch={onlineVideoBatch}
            />
          )}

          <SelectPdfDialog
            open={selectPdfModalOpen}
            onConfirm={onSelectPdfConfirm}
            onCancel={onSelectPdfCancel}
            excludeIds={excludePdfIds}
          />
        </div>
      </ResizeableAndHideableSidebar>
    </>
  );
};

export default Project;

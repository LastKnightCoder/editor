import { useProjectsI18n } from "@/features/projects/i18n";
import { useContext, useEffect, useState, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Network, House, ListChecks, ListTree, Plus, Trash2 } from "lucide-react";
import { ChevronDown } from "lucide-react";
import { WHITEBOARD_DOCUMENT_VERSION } from "@tau/whiteboard";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "@/constants";
import { ProjectTreeRows, type ProjectTreeSelection } from "./ProjectTreeRows";
import { ProjectReviewContext } from "../../../review/ProjectReviewContext";
import { Button, If, cn } from "@tau/ui";
import { ResizableAndHideableSidebar as ResizeableAndHideableSidebar } from "@tau/ui";

import { CreateProjectItem, EProjectItemType, Project as IProject, Whiteboard } from "@/types";
import { useLocalStorageState, useMemoizedFn } from "ahooks";
import useUploadResource from "@/hooks/useUploadResource";
import SelectWhiteboardModal from "@/components/SelectWhiteboardModal";
import useAddRefWhiteboard from "./useAddRefWhiteboard.ts";
import useAddRefPdf from "./ProjectItem/useAddRefPdf";
import { useProjectItemModalStates } from "../shared/hooks/useProjectItemModalStates";
import { useWebLinkHandlers } from "../shared/hooks/useWebLinkHandlers";
import { useVideoHandlers } from "../shared/hooks/useVideoHandlers";
import { usePdfHandlers, createProjectItemFromPdf } from "../shared/hooks/usePdfHandlers";
import {
  LINK_DOCUMENT_MENU_KEY,
  VIDEO_PLUGIN_MENU_PREFIX,
  buildAddMenuItems,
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
  linkMediaNotesToProject,
} from "@/commands";
import { BatchDeleteDialog } from "@/features/shared/list/BatchControls";
import { useBatchSelection } from "@/features/shared/list/useBatchSelection";
import { useListI18n } from "@/features/shared/list/i18n";
import { analyzeProjectTreeSelection, projectNodeSelectionKey } from "./projectBatchModel";
import { useProjectBatchDelete } from "./useProjectBatchDelete";
import {
  useProjectDetail,
  useProjectsList,
  useProjectRefWhiteboards,
} from "@/features/projects/queries";
import { importLocalPdf } from "../shared/utils/bookImport";
import useSettingStore from "@/stores/useSettingStore";
import { addOnlineProjectMedia } from "@/services/online-media-project";
import OnlineVideoSelectModal, {
  type OnlineVideoPickerResult,
} from "@/components/OnlineVideoSelectModal";
import RemoteVideoSelectModal from "@/components/RemoteVideoSelectModal";
import RemotePdfSelectModal from "@/components/RemotePdfSelectModal";
import WebViewSelectModal, { type WebViewSelectResult } from "@/components/WebViewSelectModal";
import { SelectPdfDialog } from "@/features/pdfs/components/SelectPdfDialog";
import { SelectMediaNoteDialog } from "@/features/media-notes/components/SelectMediaNoteDialog";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";
import type { MediaNoteEntry } from "@/types/media-note";
import { useCreatePdfRecord } from "@/features/pdfs/queries";
import ProjectMindMapView from "./ProjectMindMapView";
import { useProjectTree } from "./useProjectTreeData";
import { ActiveProjectTagFilter, ProjectTagFilter } from "./ProjectTagFilter";
import { useProjectTreeReveal } from "./useProjectTreeReveal";
import { useProjectContext } from "../ProjectContext";
import { usePage } from "@/page/PageProvider";
import { selectTreeCollapsed, useProjectTreeStore } from "@/features/projects/projectTreeStore";
import { toast, Tooltip, Menu } from "@tau/ui";
import { useTransferStore } from "@/app/transferStore";

const mediaLinkCommands = { linkMediaNotesToProject, getProjectById };

const Project = () => {
  const uploadResource = useUploadResource();
  const { t } = useProjectsI18n();
  const { t: tList } = useListI18n();
  const { projectId: id, itemId } = useProjectContext();
  const reviewTree = useContext(ProjectReviewContext);
  const { navigator } = usePage();
  const { setting } = useSettingStore(state => ({ setting: state.setting }));
  const databaseName = setting.database.active;
  const mediaLink = useDatabaseCommands(mediaLinkCommands, databaseName);
  const { connectionId: batchConnectionId } = mediaLink;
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
  const { whiteboards } = useProjectRefWhiteboards();
  const createPdf = useCreatePdfRecord();
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [linkDialogParentId, setLinkDialogParentId] = useState<number | null>(null);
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
    tagCounts,
  } = useProjectTree();
  const openItem = useMemoizedFn((itemId: number) => {
    navigator.push("project-detail", { id: Number(id), itemId });
  });

  const { revealAncestorIds, revealLinkedItem } = useProjectTreeReveal(
    databaseName,
    itemId,
    treeData
  );

  const visibleSelectionKeysRef = useRef<string[]>([]);
  const selectionKeys = useMemo(
    () => [...new Set([...treeData.nodeMap.values()].map(projectNodeSelectionKey))],
    [treeData]
  );
  const rootSelectionKeys = useMemo(
    () => [
      ...new Set(
        (tagFilter === null
          ? treeData.nodes
          : [...treeData.nodeMap.values()].filter(node => node.item.tags?.includes(tagFilter))
        ).map(projectNodeSelectionKey)
      ),
    ],
    [treeData, tagFilter]
  );
  const batchSelection = useBatchSelection(selectionKeys, {
    scopeKey: `${databaseName}:${batchConnectionId}:${id}`,
    shortcutsEnabled: sidebarView === "tree" && !hideSidebar,
    selectAllKeys: rootSelectionKeys,
    getRangeKeys: () => visibleSelectionKeysRef.current,
    onRequestDelete: (): void => batchDeletion.requestDelete(),
  });
  const {
    selecting,
    clear: clearSelection,
    toggleMode: toggleTreeSelectMode,
    toggleAll: handleToggleAllTree,
  } = batchSelection;
  const handleTagFilterChange = useMemoizedFn((tag: string | null) => {
    clearSelection();
    setTagFilter(tag);
  });
  const batchAnalysis = useMemo(
    () => analyzeProjectTreeSelection(treeData, Number(id), batchSelection.selected),
    [treeData, id, batchSelection.selected]
  );
  const batchDeletion = useProjectBatchDelete({
    databaseName,
    project,
    activeItemId: itemId,
    analysis: batchAnalysis,
    selection: batchSelection,
    reloadTree: reloadProjectTree,
  });
  const treeSelection = useMemo<ProjectTreeSelection>(
    () => ({
      selecting,
      rootNodeIds: batchAnalysis.rootNodeIds,
      inheritedNodeIds: batchAnalysis.inheritedNodeIds,
      descendantCounts: batchAnalysis.descendantCounts,
      onToggle: batchSelection.toggle,
      onStartMultiSelect: batchSelection.enterWith,
    }),
    [selecting, batchAnalysis, batchSelection.toggle, batchSelection.enterWith]
  );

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
      addOnlineMedia: async (result: OnlineVideoPickerResult) => {
        if (!project) throw new Error(t("loading.project"));
        const created = await addOnlineProjectMedia(
          "video",
          result,
          project.id,
          addingParentProjectItemId
        );
        applyProject(created.project);
        void reloadProjectTree();
        setAddingParentProjectItemId(undefined);
        if (result.items.length === 1)
          navigator.push("project-detail", { id: created.project.id, itemId: created.items[0].id });
      },
    }),
    [
      addProjectItemToTarget,
      addingParentProjectItemId,
      navigator,
      project,
      t,
      applyProject,
      reloadProjectTree,
    ]
  );

  const { providers: videoProviders } = useVideoProviders();
  const { providers: audioProviders } = useAudioProviders();
  const addMenuItems = useMemo(
    () => buildAddMenuItems(t, videoProviders, audioProviders),
    [videoProviders, audioProviders, t]
  );
  const audioAdd = useAudioNoteAdd();
  const [videoSourceId, setVideoSourceId] = useState<string | null>(null);
  const { handleOnlineVideoConfirm, handleRemoteVideoConfirm } = useVideoHandlers({
    closeModal,
    strategy: targetAwareAddStrategy,
  });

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

  const handleSelectMediaNoteConfirm = useMemoizedFn(async (entries: MediaNoteEntry[]) => {
    if (!project) return;
    const current = () =>
      useSettingStore.getState().setting.database.active === databaseName &&
      getDatabaseConnection(databaseName)?.connectionId === mediaLink.connectionId;
    try {
      const result = await mediaLink.commands.linkMediaNotesToProject(
        entries,
        project.id,
        addingParentProjectItemId
      );
      if (!current()) return;
      const updated = await mediaLink.commands.getProjectById(project.id);
      if (!current()) return;
      applyProject(updated);
      reloadProjectTree();
      setAddingParentProjectItemId(undefined);
      closeModal(ModalKey.SelectMediaNote);
      toast.success(t("mediaNote.linked", { count: result.linked }));
    } catch (error) {
      console.error("关联音视频失败:", error);
      if (current()) toast.error(t("mediaNote.linkFailed"));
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
      await audioAdd.handle(key, {
        add: async (createProjectItem, options) => {
          const [newProject, projectItem] = await addProjectItemToTarget(
            createProjectItem,
            parentProjectItemId
          );
          if (projectItem && !options?.quiet) {
            navigator.push("project-detail", { id: newProject.id, itemId: projectItem.id });
          }
          return projectItem;
        },
        addOnlineMedia: async result => {
          if (!project) throw new Error(t("loading.project"));
          const created = await addOnlineProjectMedia(
            "audio",
            result,
            project.id,
            parentProjectItemId
          );
          applyProject(created.project);
          void reloadProjectTree();
          if (result.items.length === 1)
            navigator.push("project-detail", {
              id: created.project.id,
              itemId: created.items[0].id,
            });
        },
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
    } else if (key === "link-media-note-project-item") {
      setAddingParentProjectItemId(parentProjectItemId);
      openModal(ModalKey.SelectMediaNote);
    } else if (key === LINK_DOCUMENT_MENU_KEY) {
      setLinkDialogParentId(parentProjectItemId ?? 0);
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
            <div className="flex shrink-0 items-center gap-2">
              {sidebarView === "tree" && (
                <ProjectTagFilter
                  tags={tagCounts}
                  selected={tagFilter}
                  onChange={handleTagFilterChange}
                  loading={treeLoading}
                  error={treeError}
                  onRetry={() => void reloadProjectTree()}
                />
              )}
              {sidebarView === "tree" && project.children.length > 0 && (
                <Tooltip content={t(selecting ? "batch.exit" : "batch.toggle")}>
                  <button
                    type="button"
                    aria-label={t(selecting ? "batch.exit" : "batch.toggle")}
                    onClick={toggleTreeSelectMode}
                    className={cn(
                      "hover:bg-hover flex size-[26px] cursor-pointer items-center justify-center rounded-[7px] transition-colors",
                      selecting ? "bg-selected text-accent-text" : "text-ink-2 hover:text-ink-1"
                    )}
                  >
                    <ListChecks className="size-4" strokeWidth={1.75} />
                  </button>
                </Tooltip>
              )}
              <Tooltip content={t(sidebarView === "tree" ? "tree.toMindMap" : "tree.toTree")}>
                <div
                  className={"mr-1 cursor-pointer transition-colors"}
                  onClick={() => {
                    const nextView = sidebarView === "tree" ? "mindmap" : "tree";
                    if (nextView === "mindmap" && selecting) {
                      clearSelection();
                      toast.info(t("batch.mindmapExitToast"));
                    }
                    if (nextView === "mindmap") handleTagFilterChange(null);
                    setSidebarView(nextView);
                  }}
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
          {sidebarView === "tree" && tagFilter !== null && (
            <ActiveProjectTagFilter tag={tagFilter} onClear={() => handleTagFilterChange(null)} />
          )}
          {sidebarView === "tree" && (
            <div
              className="ease-tau-out grid flex-none transition-[grid-template-rows] duration-200"
              style={{ gridTemplateRows: selecting ? "1fr" : "0fr" }}
              aria-hidden={!selecting}
              inert={!selecting}
            >
              <div className="min-h-0 overflow-hidden">
                <div
                  role="toolbar"
                  aria-label={t("batch.toggle")}
                  className="border-line-1 bg-surface-hover mb-2 flex flex-col gap-1.5 rounded-[10px] border px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="text-ink-1 min-w-0 truncate font-semibold tabular-nums">
                      {batchAnalysis.affectedNodeIds.size === 0
                        ? t("batch.prompt")
                        : batchAnalysis.cascadeCount > 0
                          ? t("batch.selectedWithCascade", {
                              roots: batchAnalysis.roots.length,
                              total: batchAnalysis.affectedNodeIds.size,
                            })
                          : t("batch.selected", { count: batchAnalysis.affectedNodeIds.size })}
                    </span>
                    <button
                      type="button"
                      onClick={handleToggleAllTree}
                      className="text-ink-2 hover:bg-hover hover:text-ink-1 shrink-0 rounded-[6px] px-1.5 py-0.5 text-[11.5px] transition-colors"
                    >
                      {rootSelectionKeys.length > 0 &&
                      rootSelectionKeys.every(key => batchSelection.selected.has(key))
                        ? t("batch.clear")
                        : t("batch.selectAll")}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant={batchAnalysis.hasPermanentDelete ? "danger" : "secondary"}
                      size="sm"
                      icon={Trash2}
                      disabled={batchAnalysis.affectedNodeIds.size === 0}
                      className="h-[26px] flex-1 text-[11.5px]"
                      onClick={batchDeletion.requestDelete}
                    >
                      {batchAnalysis.affectedNodeIds.size === 0
                        ? tList("batch.delete")
                        : batchAnalysis.hasPermanentDelete
                          ? t("batch.deleteCount", { count: batchAnalysis.affectedNodeIds.size })
                          : t("batch.removeCount", { count: batchAnalysis.affectedNodeIds.size })}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-[26px] px-2 text-[11.5px]"
                      onClick={clearSelection}
                    >
                      {tList("batch.done")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}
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
                  tagFilter={tagFilter}
                  activeItemId={itemId}
                  activeAncestorIds={revealAncestorIds}
                  onProjectItemChange={updateItem}
                  onOpenItem={openItem}
                  onLinkDocument={setLinkDialogParentId}
                  whiteboards={whiteboards}
                  refreshProject={refresh}
                  metadataError={Boolean(treeError)}
                  selection={treeSelection}
                  visibleSelectionKeysRef={visibleSelectionKeysRef}
                />
              </>
            )}
          </div>
          {linkDialogParentId !== null && (
            <LinkProjectContentDialog
              key={`${databaseName}:${linkDialogParentId}`}
              databaseName={databaseName}
              projectId={Number(id)}
              parentId={linkDialogParentId}
              treeData={treeData}
              onClose={() => setLinkDialogParentId(null)}
              onLinked={linkedIds => {
                refresh();
                void reloadProjectTree();
                if (linkedIds.length > 0) {
                  revealLinkedItem(linkDialogParentId, linkedIds[0]);
                  openItem(linkedIds[0]);
                }
              }}
              onPartialLinked={() => {
                refresh();
                void reloadProjectTree();
              }}
            />
          )}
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
            />
          )}

          <SelectPdfDialog
            open={selectPdfModalOpen}
            onConfirm={onSelectPdfConfirm}
            onCancel={onSelectPdfCancel}
            excludeIds={excludePdfIds}
          />

          <SelectMediaNoteDialog
            open={modalStates[ModalKey.SelectMediaNote]}
            projectId={project?.id}
            onConfirm={handleSelectMediaNoteConfirm}
            onCancel={() => closeModal(ModalKey.SelectMediaNote)}
          />

          {batchDeletion.request && (
            <BatchDeleteDialog {...batchDeletion.request} open={batchDeletion.open} />
          )}
        </div>
      </ResizeableAndHideableSidebar>
    </>
  );
};

export default Project;

import { addOnlineProjectMedia } from "@/services/online-media-project";
import { useProjectsI18n } from "@/features/projects/i18n";
import { useState, useEffect, memo, useRef, useMemo } from "react";
import classnames from "classnames";
import { useCreation, useMemoizedFn } from "ahooks";
import useUploadResource from "@/hooks/useUploadResource";
import {
  getFileBaseName,
  selectFile,
  getProjectItemsByIds,
  updateProjectItemMetadata,
  createEmptyVideoNote,
  createWhiteboardContent,
  addChildProjectItem,
  createDataTable,
  updateWebLink,
  moveProjectTreeItem,
  linkMediaNotesToProject,
  getProjectItemById,
} from "@/commands";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "@/constants";
import useProjectWebLinkMeta from "@/hooks/useProjectWebLinkMeta";
import SelectWhiteboardModal from "@/components/SelectWhiteboardModal";
import { SelectPdfDialog } from "@/features/pdfs/components/SelectPdfDialog";
import { SelectMediaNoteDialog } from "@/features/media-notes/components/SelectMediaNoteDialog";
import type { MediaNoteEntry } from "@/types/media-note";
import { useCreatePdfRecord } from "@/features/pdfs/queries";
import { WHITEBOARD_DOCUMENT_VERSION } from "@tau/whiteboard";
import { useDraggingStore } from "@/stores/useDraggingStore";
import useSettingStore from "@/stores/useSettingStore";
import {
  useProjectTreeExpandedStore,
  openEntryKey,
  readPersistedOpen,
} from "@/features/projects/projectTreeExpandedStore";
import useDragAndDrop, { EDragPosition, IDragItem } from "@/hooks/useDragAndDrop";
import useAddRefWhiteboard from "../useAddRefWhiteboard";
import useAddRefPdf from "./useAddRefPdf";
import { useProjectItemModalStates } from "../../shared/hooks/useProjectItemModalStates";
import { useWebLinkHandlers } from "../../shared/hooks/useWebLinkHandlers";
import { useVideoHandlers, createChildVideoStrategy } from "../../shared/hooks/useVideoHandlers";
import {
  usePdfHandlers,
  createChildPdfStrategy,
  createProjectItemFromPdf,
} from "../../shared/hooks/usePdfHandlers";
import {
  LINK_DOCUMENT_MENU_KEY,
  VIDEO_PLUGIN_MENU_PREFIX,
  buildAddMenuItems,
} from "../../shared/constants/menuItems";
import { useAudioNoteAdd } from "../../shared/useAudioNoteAdd";
import { useAudioProviders } from "@/hooks/useAudioProviders";
import { useVideoProviders } from "@/hooks/useVideoProviders";
import { renderMenuEntries } from "../../shared/menuEntries";
import { ModalKey } from "../../shared/constants/modalKeys";

import SVG from "react-inlinesvg";
import {
  CreateProjectItem,
  EProjectItemType,
  Whiteboard,
  type ProjectItem,
  type ProjectTreeItem,
} from "@/types";
import { importLocalPdf } from "../../shared/utils/bookImport";
import {
  BookMarked,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Plus,
  Globe,
  Video,
  AudioLines,
  Table,
} from "lucide-react";
import { getEditorText, defaultProjectItemEventBus } from "@/utils";
import whiteboardIcon from "@/assets/icons/white-board.svg";

import { EditText, EditTextHandle } from "@tau/ui";
import OnlineVideoSelectModal from "@/components/OnlineVideoSelectModal";
import RemoteVideoSelectModal from "@/components/RemoteVideoSelectModal";
import RemotePdfSelectModal from "@/components/RemotePdfSelectModal";
import WebViewSelectModal, { type WebViewSelectResult } from "@/components/WebViewSelectModal";

import { useProjectItemActions } from "./ProjectItemActionsProvider";
import { ProjectItemDialog } from "./ProjectItemDialog";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { getDatabaseConnection } from "@/services/command-context";

import { preparedProjectTreeItem } from "../projectTreeItem";
import { toast, Tooltip, Menu } from "@tau/ui";
import { SelectionCheckbox } from "@/features/shared/list/BatchControls";
import { useTransferStore } from "@/app/transferStore";

const metadataCommands = { updateProjectItemMetadata };
const mediaLinkCommands = { linkMediaNotesToProject, getProjectItemById };
const NO_CHILDREN: number[] = [];

const TOP_DROP_INDICATOR_CLASS = [
  "before:content-['']",
  "before:absolute",
  "before:left-[2px]",
  "before:[top:-2px]",
  "before:h-[2px]",
  "before:w-[calc(100%-4px)]",
  "before:bg-accent-text",
  "after:content-['']",
  "after:absolute",
  "after:[top:-5px]",
  "after:left-0",
  "after:border-[4px]",
  "after:border-transparent",
  "after:border-l-accent-text",
].join(" ");

const BOTTOM_DROP_INDICATOR_CLASS = [
  "before:content-['']",
  "before:absolute",
  "before:left-[2px]",
  "before:[bottom:-2px]",
  "before:h-[2px]",
  "before:w-[calc(100%-4px)]",
  "before:bg-accent-text",
  "after:content-['']",
  "after:absolute",
  "after:[bottom:-5px]",
  "after:left-0",
  "after:border-[4px]",
  "after:border-transparent",
  "after:border-l-accent-text",
].join(" ");

const INSIDE_DROP_INDICATOR_CLASS = [
  "border",
  "border-dashed",
  "border-accent-text",
  "bg-accent-soft",
].join(" ");

// 层级色只分两档，更深层回到中性，避免与选中态的强调色争抢
const getFolderToneClass = (depth: number) => {
  if (depth === 0) return "text-accent-text fill-accent-soft";
  if (depth === 1) return "text-accent-text/60";
  return "text-ink-2";
};

interface IProjectItemProps {
  databaseName: string;
  projectId: number;
  projectItem: ProjectItem;
  metadata: ProjectTreeItem;
  mountKey: string;
  selectionKey?: string;
  isActive: boolean;
  getActiveItemId: () => number | undefined;
  onInteractionChange: (key: string, active: boolean) => void;
  onProjectItemChange: (item: ProjectItem) => void;
  onOpenItem: (id: number) => void;
  onLinkDocument?: (parentProjectItemId: number) => void;
  projectItemId: number;
  parentProjectItemId: number;
  isRoot?: boolean;
  path: number[];
  parentChildren: number[];
  expanded?: boolean;
  hasVisibleChildren?: boolean;
  onExpandedChange?: (open: boolean) => void;
  whiteboards: Whiteboard[];
  refreshProject?: () => void;
  selecting?: boolean;
  isRootSelected?: boolean;
  isInherited?: boolean;
  descendantCount?: number;
  onToggleSelect?: (selectionKey: string, shiftKey: boolean) => void;
  onStartMultiSelect?: (selectionKey: string) => void;
}

const ProjectItem = memo((props: IProjectItemProps) => {
  const {
    databaseName,
    projectId,
    projectItem: preparedItem,
    metadata,
    mountKey,
    isActive,
    getActiveItemId,
    onInteractionChange,
    onProjectItemChange: setProjectItem,
    onOpenItem,
    onLinkDocument,
    projectItemId,
    isRoot = false,
    parentProjectItemId,
    path,
    parentChildren,
    expanded,
    hasVisibleChildren,
    onExpandedChange,
    whiteboards,
    refreshProject,
    selectionKey,
    selecting = false,
    isRootSelected = false,
    isInherited = false,
    descendantCount = 0,
    onToggleSelect,
    onStartMultiSelect,
  } = props;
  const projectItem = useMemo(
    () => preparedProjectTreeItem(metadata, preparedItem),
    [metadata, preparedItem]
  );

  const projectItemEventBus = useCreation(() => defaultProjectItemEventBus.createEditor(), []);
  const uploadResource = useUploadResource();

  const { t } = useProjectsI18n();
  const { commands, connectionId } = useDatabaseCommands(metadataCommands, databaseName);
  const mediaLink = useDatabaseCommands(mediaLinkCommands, databaseName);
  const hoverClass = "hover:bg-hover";
  const activeClass = "bg-accent-soft text-accent-text";
  const borderClass = "border-line-1";

  const [titleEditable, setTitleEditable] = useState(false);
  const titleRef = useRef<EditTextHandle>(null);
  const titleAnchorRef = useRef<HTMLDivElement>(null);
  const [titleTruncated, setTitleTruncated] = useState(false);
  const [openMenus, setOpenMenus] = useState({ more: false, add: false });
  // 展开状态受控于域 store（值语义 = 是否展开，与持久层历史格式一致；树视图与
  // 思维导图共用）。定位脉冲由 ProjectList 的 batchReveal 统一写入，本组件只表达用户意图。
  // 订阅必须落在 open 值上（方法引用恒定，订阅它 store 更新不会触发重渲染，
  // 展开态将依赖无关渲染的时序而闪烁）
  const storedOpen = useProjectTreeExpandedStore(
    state => state.open[openEntryKey(databaseName, projectItemId)]
  );
  const setOpen = useProjectTreeExpandedStore(state => state.setOpen);
  const folderOpen =
    expanded ?? storedOpen ?? readPersistedOpen(databaseName, projectItemId) ?? path.length === 1;

  const { modalStates, openModal, closeModal } = useProjectItemModalStates();
  const { createWebLinkRecord, handleSelectWebviewFile } = useWebLinkHandlers({
    uploadResource,
  });

  const videoStrategy = useMemo(
    () =>
      createChildVideoStrategy({
        projectItem,
        projectId,
        addChildProjectItem,
        setProjectItem,
        projectItemEventBus,
      }),
    [projectItem, projectId, projectItemEventBus]
  );

  const createPdf = useCreatePdfRecord();
  const pdfStrategy = useMemo(
    () =>
      createChildPdfStrategy({
        projectItem,
        projectId,
        addChildProjectItem,
        setProjectItem,
        projectItemEventBus,
      }),
    [projectItem, projectId, projectItemEventBus]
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
    strategy: videoStrategy,
  });

  const { handleRemotePdfConfirm, handleSelectPdfConfirm } = usePdfHandlers({
    closeModal,
    strategy: pdfStrategy,
  });

  const {
    title: projectItemTitle,
    url: displayWebviewUrl,
    linkId: webLinkId,
  } = useProjectWebLinkMeta(projectItem);

  useEffect(() => {
    const titleElement = titleAnchorRef.current?.firstElementChild;
    if (!(titleElement instanceof HTMLElement)) return;

    const measure = () => {
      setTitleTruncated(titleElement.scrollWidth > titleElement.clientWidth);
    };
    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(titleElement);
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(titleElement, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [projectItem?.id, titleEditable]);

  // 激活项是文件夹时展开自身并沿父链联动（itemId 为导航事件源，effect 合法）
  useEffect(() => {
    if (isActive) setOpen(databaseName, projectItemId, true);
  }, [isActive, databaseName, projectItemId, setOpen]);

  const {
    selectWhiteboardModalOpen,
    openSelectWhiteboardModal,
    selectedWhiteboards,
    excludeWhiteboardIds,
    onOk: onWhiteboardOk,
    onCancel: onWhiteboardCancel,
    onChange: onWhiteboardChange,
    multiple,
  } = useAddRefWhiteboard(whiteboards, projectId, projectItem);

  const handleOnSelectWhiteboardOk = useMemoizedFn(async (whiteboards: Whiteboard[]) => {
    const res = await onWhiteboardOk(whiteboards);
    if (res) {
      const [parentProjectItem] = res;
      if (parentProjectItem) {
        setProjectItem(parentProjectItem as ProjectItem);
        projectItemEventBus.publishProjectItemEvent(
          "project-item:updated",
          parentProjectItem as ProjectItem
        );
      }
    }
  });

  const handleSelectMediaNoteConfirm = useMemoizedFn(async (entries: MediaNoteEntry[]) => {
    const current = () =>
      useSettingStore.getState().setting.database.active === databaseName &&
      getDatabaseConnection(databaseName)?.connectionId === mediaLink.connectionId;
    try {
      const result = await mediaLink.commands.linkMediaNotesToProject(
        entries,
        projectId,
        projectItemId
      );
      if (!current()) return;
      const updated = await mediaLink.commands.getProjectItemById(projectItemId);
      if (!current()) return;
      if (updated) {
        setProjectItem(updated);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", updated);
      }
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
    projectItem,
  });

  const handleWebviewConfirm = useMemoizedFn(async (result: WebViewSelectResult) => {
    if (!projectItem || !projectId) {
      toast.error(t("loading.document"));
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

      const [parentProjectItem] = await addChildProjectItem(projectItem.id, createProjectItem);

      if (parentProjectItem) {
        setProjectItem(parentProjectItem);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
      }

      closeModal(ModalKey.Webview);
      toast.success(t("web.added"));
    } catch (error) {
      console.error("添加网页失败:", error);
      toast.error(t("web.failed"));
    }
  });

  useEffect(() => {
    if (!titleEditable && projectItem) titleRef.current?.setValue(projectItem.title);
  }, [projectItem?.title, titleEditable]);

  const onDrop = useMemoizedFn(async (dragItem: IDragItem, dragPosition: EDragPosition) => {
    if (selecting || !projectItem || !projectId) return;
    const cleanDragItem: IDragItem = {
      itemId: dragItem.itemId,
      parentId: dragItem.parentId,
      isRoot: dragItem.isRoot,
      path: dragItem.path,
      children: dragItem.children,
      parentChildren: dragItem.parentChildren,
    };

    try {
      useDraggingStore.setState({
        dragging: true,
      });
      const result = await moveProjectTreeItem(projectId, {
        dragItem: cleanDragItem,
        dropTargetId: projectItemId,
        dropTargetParentId: parentProjectItemId,
        dropTargetIsRoot: isRoot,
        dragPosition,
      });
      if (!result) {
        toast.warning(t("move.failed"));
        return;
      }
      const needRefreshId = [...result.refreshItemIds];
      if (dragItem.isRoot || (dragPosition !== EDragPosition.Inside && isRoot)) {
        refreshProject?.();
      }
      const itemId = getActiveItemId();
      if (
        itemId &&
        [dragItem.itemId, dragItem.parentId, projectItemId, parentProjectItemId].includes(itemId)
      ) {
        needRefreshId.push(itemId);
      }
      const updatedProjectItems = await getProjectItemsByIds([...new Set(needRefreshId)]);
      updatedProjectItems.forEach(updatedProjectItem => {
        if (!updatedProjectItem) return;
        defaultProjectItemEventBus
          .createEditor()
          .publishProjectItemEvent("project-item:updated", updatedProjectItem);
      });
    } finally {
      useDraggingStore.setState({
        dragging: false,
      });
    }
  });

  // 拖拽项与子级 path 引用稳定化：内联对象/数组会在每次渲染时重建，既让
  // getEditorText 全量遍历文档 content 重复执行，又击穿子级 memo——展开/收起
  // 一次就级联重渲染整棵子树
  const dragItem = useMemo(
    () => ({
      itemId: projectItemId,
      parentId: parentProjectItemId,
      isRoot,
      path,
      onDrop,
      children: projectItem?.children ?? NO_CHILDREN,
      parentChildren,
      chatContentReference: projectItem?.contentId
        ? {
            entityType: "project-item" as const,
            entityId: projectItem.id,
            contentId: projectItem.contentId,
            title:
              (projectItem.projectItemType === EProjectItemType.WebView
                ? projectItemTitle
                : projectItem.title) || `项目文档 #${projectItem.id}`,
            previewText: getEditorText(projectItem.content, 160),
          }
        : undefined,
    }),
    [
      projectItemId,
      parentProjectItemId,
      isRoot,
      path,
      onDrop,
      parentChildren,
      projectItem,
      projectItemTitle,
    ]
  );
  const { drag, drop, isDragging, dropContainerRef, dragPosition, isOver, canDrop } =
    useDragAndDrop(dragItem);

  const interacting =
    titleEditable ||
    isDragging ||
    openMenus.more ||
    openMenus.add ||
    selectWhiteboardModalOpen ||
    selectPdfModalOpen ||
    Object.values(modalStates).some(Boolean);
  useEffect(() => {
    onInteractionChange(mountKey, interacting);
    return () => onInteractionChange(mountKey, false);
  }, [mountKey, interacting, onInteractionChange]);

  const { moreMenuItems, handleMoreMenuClick } = useProjectItemActions({
    scopeId: mountKey,
    projectId,
    projectItem,
    parentProjectItemId,
    isRoot,
    onProjectItemChange: setProjectItem,
    refreshProject,
    onStartMultiSelect:
      selectionKey && onStartMultiSelect ? () => onStartMultiSelect(selectionKey) : undefined,
    getTitleHandle: () => titleRef.current,
    onRequestInlineTitleEdit: () => {
      setTitleEditable(true);
      requestAnimationFrame(() => {
        titleRef.current?.setContentEditable(true);
        titleRef.current?.selectAll();
      });
    },
  });

  const handleAddMenuClick = useMemoizedFn(async (key: string) => {
    if (key === "add-project-item") {
      if (!projectItemId) return;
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
      const [parentProjectItem] = await addChildProjectItem(projectItemId, createProjectItem);
      if (parentProjectItem) {
        setProjectItem(parentProjectItem);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
      }
    } else if (key === "add-white-board-project-item") {
      if (!projectItemId) return;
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
      const [parentProjectItem] = await addChildProjectItem(projectItemId, createProjectItem);
      if (parentProjectItem) {
        setProjectItem(parentProjectItem);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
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
        toast.error(t("video.failed"));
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
      const [parentProjectItem] = await addChildProjectItem(projectItemId, createProjectItem);
      if (parentProjectItem) {
        setProjectItem(parentProjectItem);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
      }
    } else if (
      await audioAdd.handle(key, {
        add: async createProjectItem => {
          const [parentProjectItem, created] = await addChildProjectItem(
            projectItemId,
            createProjectItem
          );
          if (parentProjectItem) {
            setProjectItem(parentProjectItem);
            projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
          }
          return created;
        },
        addOnlineMedia: async result => {
          const created = await addOnlineProjectMedia("audio", result, projectId, projectItemId);
          if (created.parent) {
            setProjectItem(created.parent);
            projectItemEventBus.publishProjectItemEvent("project-item:updated", created.parent);
          }
        },
      })
    ) {
      // 音频的本地 / 远程 / 插件入口
    } else if (key === "add-remote-video-note-project-item") {
      openModal(ModalKey.WebVideo);
    } else if (key.startsWith(VIDEO_PLUGIN_MENU_PREFIX)) {
      setVideoSourceId(key.slice(VIDEO_PLUGIN_MENU_PREFIX.length));
      openModal(ModalKey.OnlineVideo);
    } else if (key === "add-webview-project-item") {
      openModal(ModalKey.Webview);
    } else if (key === "add-table-project-item") {
      if (!projectItemId) return;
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
      const [parentProjectItem] = await addChildProjectItem(projectItemId, createProjectItem);
      if (parentProjectItem) {
        setProjectItem(parentProjectItem);
        projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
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
        await pdfStrategy.addProjectItem(createProjectItemFromPdf(pdf));
        toast.success(t("pdf.localAdded"));
      } catch (error) {
        console.error("添加本地 PDF 失败:", error);
        toast.error(t("pdf.localFailed"));
      }
    } else if (key === "add-remote-pdf-project-item") {
      openModal(ModalKey.RemotePdf);
    } else if (key === "link-pdf-project-item") {
      openSelectPdfModal();
    } else if (key === "link-media-note-project-item") {
      openModal(ModalKey.SelectMediaNote);
    } else if (key === LINK_DOCUMENT_MENU_KEY) {
      onLinkDocument?.(projectItem.id);
    } else if (key === "link-white-board-project-item") {
      openSelectWhiteboardModal();
    } else if (key === "import-markdown") {
      useTransferStore
        .getState()
        .openImportWizard({ target: "project", projectId, parentItemId: projectItemId });
    }
  });

  if (!projectItem) return null;

  const depth = path.length - 1;
  const hasChildren = hasVisibleChildren ?? projectItem.children.length > 0;
  const leafIconClass = classnames("size-4", isActive ? "text-accent-text" : "text-ink-3");
  const titleToneClass = isActive
    ? "text-accent-text font-semibold"
    : hasChildren
      ? depth === 0
        ? "text-ink-1 font-semibold"
        : "text-ink-1 font-medium"
      : "text-ink-2";
  // 与折叠箭头同一原则:行已有 hover 背景,按钮只用透明度反馈,避免双重背景
  const actionButtonClass =
    "flex size-[22px] cursor-pointer items-center justify-center opacity-60 transition-opacity duration-200 hover:opacity-100";

  const renderItemIcon = () => {
    if (hasChildren) {
      const FolderIcon = folderOpen ? FolderOpen : Folder;
      return (
        <FolderIcon
          className={classnames("size-4", getFolderToneClass(depth))}
          strokeWidth={1.75}
        />
      );
    }
    switch (projectItem.projectItemType) {
      case EProjectItemType.Whiteboard:
        return <SVG src={whiteboardIcon} className={leafIconClass} />;
      case EProjectItemType.VideoNote:
        return <Video className={leafIconClass} strokeWidth={1.75} />;
      case EProjectItemType.AudioNote:
        return <AudioLines className={leafIconClass} strokeWidth={1.75} />;
      case EProjectItemType.WebView:
        return <Globe className={leafIconClass} strokeWidth={1.75} />;
      case EProjectItemType.TableView:
        return <Table className={leafIconClass} strokeWidth={1.75} />;
      case EProjectItemType.Pdf:
        return <BookMarked className={leafIconClass} strokeWidth={1.75} />;
      default:
        return <FileText className={leafIconClass} strokeWidth={1.75} />;
    }
  };

  return (
    <>
      <div
        data-project-tree-item={projectItemId}
        ref={node => {
          drag(selecting ? null : node);
        }}
        style={{ paddingLeft: (path.length - 1) * 12 }}
        className={classnames("relative transition-opacity", {
          "opacity-50": !selecting && isDragging,
        })}
      >
        <div
          ref={node => {
            dropContainerRef.current = node;
            drop(selecting ? null : node);
          }}
          className={classnames(
            "group/row relative flex min-w-0 cursor-pointer items-center justify-between rounded-[6px] border border-transparent pl-[4px] pr-[2px] transition-all duration-200",
            {
              "bg-selected text-ink-1 font-medium shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--tau-accent)_22%,transparent)]":
                selecting && isRootSelected,
              "bg-accent-soft/45 text-ink-2": selecting && !isRootSelected && isInherited,
              [activeClass]: !selecting && isActive,
              [hoverClass]:
                (!selecting && !isActive) || (selecting && !isRootSelected && !isInherited),
              [TOP_DROP_INDICATOR_CLASS]:
                !selecting && isOver && canDrop && dragPosition === EDragPosition.Top,
              [BOTTOM_DROP_INDICATOR_CLASS]:
                !selecting && isOver && canDrop && dragPosition === EDragPosition.Bottom,
              [INSIDE_DROP_INDICATOR_CLASS]:
                !selecting && isOver && canDrop && dragPosition === EDragPosition.Inside,
            }
          )}
          onClick={e => {
            if (
              selectionKey &&
              onToggleSelect &&
              (selecting || e.metaKey || e.ctrlKey || e.shiftKey)
            ) {
              e.preventDefault();
              if (isInherited) {
                toast.info(t("batch.inheritedToast"));
                return;
              }
              onToggleSelect(selectionKey, e.shiftKey);
              return;
            }
            onOpenItem(projectItem.id);
          }}
          role="treeitem"
          aria-selected={selecting ? isRootSelected || isInherited : isActive}
          aria-level={depth + 1}
          aria-expanded={hasChildren ? folderOpen : undefined}
        >
          <div className="flex min-h-[30px] min-w-0 flex-1 items-center gap-[6px] overflow-hidden">
            {selecting && selectionKey && onToggleSelect && (
              <span
                className="-ml-0.5 flex flex-none items-center"
                onClick={e => {
                  e.stopPropagation();
                  if (isInherited) {
                    toast.info(t("batch.inheritedToast"));
                    return;
                  }
                  onToggleSelect(selectionKey, e.shiftKey);
                }}
              >
                <SelectionCheckbox checked={isRootSelected} inherited={isInherited} />
              </span>
            )}
            {hasChildren ? (
              <button
                type="button"
                aria-label={t(folderOpen ? "node.collapse" : "node.expand")}
                className="text-ink-1 flex size-4 flex-none items-center justify-center opacity-45 transition-opacity duration-200 hover:opacity-100"
                onClick={e => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (onExpandedChange) onExpandedChange(!folderOpen);
                  else setOpen(databaseName, projectItemId, !folderOpen);
                }}
              >
                <ChevronRight
                  className={classnames("size-[13px] transition-transform duration-150", {
                    "rotate-90": folderOpen,
                  })}
                  strokeWidth={2}
                />
              </button>
            ) : (
              // 叶子节点保留箭头槽位:与同层文件夹图标对齐,并维持相对父级的缩进层级
              <span className="size-4 flex-none" aria-hidden />
            )}
            <span className="flex size-4 flex-none items-center justify-center">
              {renderItemIcon()}
            </span>
            <div className="min-w-0 flex-1 overflow-hidden">
              <Tooltip
                content={
                  projectItem.projectItemType === EProjectItemType.WebView
                    ? projectItemTitle
                    : projectItem.title
                }
                disabled={titleEditable || !titleTruncated}
                delay={1000}
              >
                <div
                  ref={titleAnchorRef}
                  className={classnames("min-w-0 max-w-full", titleEditable ? "w-full" : "w-fit")}
                >
                  <EditText
                    className={classnames(
                      "w-full min-w-0 max-w-full truncate leading-[30px]",
                      titleToneClass,
                      {
                        [`rounded border ${borderClass} px-2 whitespace-normal`]: titleEditable,
                      }
                    )}
                    key={projectItem.id}
                    ref={titleRef}
                    defaultValue={
                      projectItem.projectItemType === EProjectItemType.WebView
                        ? projectItemTitle
                        : projectItem.title
                    }
                    contentEditable={titleEditable}
                    onPressEnter={() => {
                      const textContent =
                        titleRef.current?.getValue() ||
                        (projectItem.projectItemType === EProjectItemType.WebView
                          ? projectItemTitle
                          : projectItem?.title) ||
                        "";
                      setTitleEditable(false);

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
                        commands
                          .updateProjectItemMetadata({
                            id: projectItem.id,
                            title: nextTitle,
                          })
                          .then(newProjectItem => {
                            if (
                              !newProjectItem ||
                              useSettingStore
                                .getState()
                                .setting.database.active.replace(/\.db$/, "") !==
                                databaseName.replace(/\.db$/, "") ||
                              (connectionId &&
                                getDatabaseConnection(databaseName)?.connectionId !== connectionId)
                            )
                              return;
                            setProjectItem(newProjectItem);
                            setTitleEditable(false);
                            titleRef.current?.setContentEditable(false);
                            projectItemEventBus.publishProjectItemEvent(
                              "project-item:updated",
                              newProjectItem
                            );
                          });
                      }
                    }}
                  />
                </div>
              </Tooltip>
            </div>
          </div>
          {selecting ? (
            <div className="flex flex-none items-center pr-1.5">
              {isRootSelected && !folderOpen && descendantCount > 0 && (
                <span className="bg-danger-soft text-danger rounded-[4px] px-1.5 py-px text-[10px] font-semibold tabular-nums">
                  {t("batch.collapsedChildren", { count: descendantCount })}
                </span>
              )}
              {!isRootSelected && isInherited && (
                <span className="text-ink-3 text-[10.5px]">{t("batch.inheritedBadge")}</span>
              )}
            </div>
          ) : (
            <div
              onClick={e => {
                e.stopPropagation();
              }}
              className={[
                "text-ink-2 pointer-events-none flex flex-none items-center opacity-0 transition-opacity",
                "group-hover/row:pointer-events-auto group-hover/row:opacity-100",
                // 菜单展开期间鼠标已离开行，靠触发器的 aria-expanded 保持可见，避免锚点消失
                "has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100",
              ].join(" ")}
            >
              <Menu
                align="end"
                onOpenChange={more => setOpenMenus(current => ({ ...current, more }))}
                trigger={
                  <div className={actionButtonClass}>
                    <MoreHorizontal className="size-[14px]" strokeWidth={1.75} />
                  </div>
                }
              >
                {renderMenuEntries(moreMenuItems, key => void handleMoreMenuClick(key))}
              </Menu>
              <Menu
                align="end"
                onOpenChange={add => setOpenMenus(current => ({ ...current, add }))}
                trigger={
                  <div className={actionButtonClass}>
                    <Plus className="size-[14px]" strokeWidth={1.75} />
                  </div>
                }
              >
                {renderMenuEntries(addMenuItems, key => void handleAddMenuClick(key))}
              </Menu>
            </div>
          )}
        </div>
      </div>
      <ProjectItemDialog open={selectWhiteboardModalOpen}>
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
      </ProjectItemDialog>
      <ProjectItemDialog open={selectPdfModalOpen}>
        <SelectPdfDialog
          open={selectPdfModalOpen}
          onConfirm={onSelectPdfConfirm}
          onCancel={onSelectPdfCancel}
          excludeIds={excludePdfIds}
        />
      </ProjectItemDialog>
      <ProjectItemDialog open={modalStates[ModalKey.SelectMediaNote]}>
        <SelectMediaNoteDialog
          open={modalStates[ModalKey.SelectMediaNote]}
          projectId={projectId}
          onConfirm={handleSelectMediaNoteConfirm}
          onCancel={() => closeModal(ModalKey.SelectMediaNote)}
        />
      </ProjectItemDialog>
      <ProjectItemDialog open={modalStates.webVideo}>
        <RemoteVideoSelectModal
          open={modalStates.webVideo}
          onCancel={() => closeModal(ModalKey.WebVideo)}
          onConfirm={handleRemoteVideoConfirm}
        />
      </ProjectItemDialog>
      <ProjectItemDialog open={modalStates.remotePdf}>
        <RemotePdfSelectModal
          open={modalStates.remotePdf}
          onCancel={() => closeModal(ModalKey.RemotePdf)}
          onConfirm={handleRemotePdfConfirm}
        />
      </ProjectItemDialog>

      <ProjectItemDialog open={modalStates.webview}>
        <WebViewSelectModal
          open={modalStates.webview}
          onCancel={() => closeModal(ModalKey.Webview)}
          onSelectFile={handleSelectWebviewFile}
          onConfirm={handleWebviewConfirm}
        />
      </ProjectItemDialog>
      {audioAdd.modals}

      {videoSourceId && (
        <OnlineVideoSelectModal
          providerId={videoSourceId}
          open={modalStates.onlineVideo}
          onCancel={() => closeModal(ModalKey.OnlineVideo)}
          onConfirm={handleOnlineVideoConfirm}
        />
      )}
    </>
  );
});

export default ProjectItem;

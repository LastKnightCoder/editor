import { useProjectsI18n } from "@/features/projects/i18n";
import { memo, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderMenuEntries, type MenuEntryList } from "../shared/menuEntries";
import { Menu, ContextMenu } from "@tau/ui";
import { AudioLines, FileText, FolderOpen, Globe, Plus, Table, Video } from "lucide-react";
import { useDrag, useDrop } from "react-dnd";
import classnames from "classnames";
import { EditText, EditTextHandle } from "@tau/ui";
import MindMap from "@/components/MindMap";
import type { MindMapNodeActionContext } from "@/components/MindMap";
import { MindMapNodeData } from "@/components/MindMap/types";
import { EProjectItemType, ICard, Project, Whiteboard } from "@/types";
import { EDragPosition, IDragItem, type as sidebarDragType } from "@/hooks/useDragAndDrop";
import { usePage } from "@/page/PageProvider";
import { updateProjectItemMetadata } from "@/commands";
import { defaultProjectItemEventBus } from "@/utils";
import { ProjectTreeData, canMoveProjectTreeItem } from "@/utils/projectTree";
import { useProjectTreeExpandedStore } from "@/features/projects/projectTreeExpandedStore";
import {
  buildMindMapDropGuide,
  getMindMapDropPlacement,
  MindMapDropPlacement,
} from "@/utils/mindMapTreeUtils";
import { useProjectTreeOperations } from "./useProjectTreeOperations";
import {
  ProjectMindMapNodeMeta,
  buildProjectMindMapData,
  getProjectMindMapNodeId,
  getProjectMindMapRootId,
  parseProjectMindMapItemId,
} from "./projectMindMap";
import { useProjectItemActions } from "./ProjectItem/ProjectItemActionsProvider";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { currentCommandScope, getDatabaseConnection } from "@/services/command-context";

const metadataCommands = { updateProjectItemMetadata };

interface ProjectMindMapViewProps {
  project: Project;
  treeData: ProjectTreeData;
  activeItemId?: number;
  databaseName: string;
  cards: ICard[];
  whiteboards: Whiteboard[];
  addMenuItems: MenuEntryList;
  onAddMenuClick: (key: string, parentProjectItemId?: number) => void;
  refreshProject: () => void;
  reloadTree: (options?: { silent?: boolean }) => void | Promise<void>;
  initialPan?: { x: number; y: number };
  initialZoom?: number;
  onViewportChange?: (viewport: { pan: { x: number; y: number }; zoom: number }) => void;
}

const getItemIcon = (type?: EProjectItemType, hasChildren = false) => {
  if (hasChildren) return <FolderOpen className="size-4" strokeWidth={1.75} />;
  if (!type) return <FolderOpen className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.Whiteboard)
    return <FolderOpen className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.VideoNote) return <Video className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.AudioNote)
    return <AudioLines className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.WebView) return <Globe className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.TableView) return <Table className="size-4" strokeWidth={1.75} />;
  if (type === EProjectItemType.Pdf)
    return <FileText className="size-4 text-red-500" strokeWidth={1.75} />;
  return <FileText className="size-4" strokeWidth={1.75} />;
};

const PROJECT_NODE_SELECTOR = "data-project-mindmap-node-id";
const PROJECT_ROOT_SELECTOR = "data-project-mindmap-root";

const isDropPlacementAllowed = (
  placement: MindMapDropPlacement | null,
  dragItem: IDragItem,
  treeData: ProjectTreeData
) => {
  if (!placement) return false;
  if (dragItem.parentId === placement.parentId && dragItem.isRoot === placement.parentIsRoot) {
    const currentIndex = dragItem.parentChildren.findIndex(id => id === dragItem.itemId);
    if (
      currentIndex >= 0 &&
      (placement.insertIndex === currentIndex || placement.insertIndex === currentIndex + 1)
    ) {
      return false;
    }
  }

  const parentChildren = placement.parentIsRoot
    ? treeData.nodes.map(node => node.item.id)
    : treeData.itemMap.get(placement.parentId)?.children;

  return canMoveProjectTreeItem({
    treeData,
    dragItem,
    dropTargetId: placement.referenceNodeId
      ? (treeData.nodeMap.get(placement.referenceNodeId)?.item.id ?? dragItem.itemId)
      : placement.parentId,
    dragPosition:
      placement.indicator === "inside"
        ? EDragPosition.Inside
        : placement.indicator === "top"
          ? EDragPosition.Top
          : EDragPosition.Bottom,
    insertParentId: placement.parentId,
    insertParentChildren: parentChildren,
    insertParentIsRoot: placement.parentIsRoot,
  });
};

const ProjectMindMapItemActions = memo(
  ({
    content,
    meta,
    activeItemId,
    reloadTree,
    refreshProject,
    startEditing,
  }: {
    content: ReactNode;
    meta: ProjectMindMapNodeMeta;
    activeItemId?: number;
    reloadTree: ProjectMindMapViewProps["reloadTree"];
    refreshProject: ProjectMindMapViewProps["refreshProject"];
    startEditing: () => void;
  }) => {
    const { moreMenuItems, handleMoreMenuClick } = useProjectItemActions({
      scopeId: meta.mountKey,
      projectId: meta.projectId,
      projectItem: meta.projectItem,
      parentProjectItemId: meta.parentId || meta.projectId,
      isRoot: Boolean(meta.isRoot),
      activeItemId,
      refreshProject,
      reloadTree,
      onProjectItemChange: () => {
        void reloadTree({ silent: true });
      },
      onRequestInlineTitleEdit: startEditing,
    });

    if (!moreMenuItems || moreMenuItems.length === 0) {
      return <>{content}</>;
    }

    return (
      <>
        <ContextMenu
          content={renderMenuEntries(moreMenuItems, key => {
            handleMoreMenuClick?.(key);
          })}
        >
          {content}
        </ContextMenu>
      </>
    );
  }
);

ProjectMindMapItemActions.displayName = "ProjectMindMapItemActions";

const MindMapNodeContent = memo(
  ({
    node,
    onRename,
    reloadTree,
    activeItemId,
    refreshProject,
    activeDropPlacement,
  }: {
    node: MindMapNodeData;
    onRename: (meta: ProjectMindMapNodeMeta, title: string) => void;
    reloadTree: ProjectMindMapViewProps["reloadTree"];
    activeItemId?: number;
    refreshProject: ProjectMindMapViewProps["refreshProject"];
    activeDropPlacement: MindMapDropPlacement | null;
  }) => {
    const meta = node.meta as ProjectMindMapNodeMeta;
    const nodeRef = useRef<HTMLDivElement | null>(null);
    const titleRef = useRef<EditTextHandle>(null);
    const [editing, setEditing] = useState(false);
    const isProject = meta.nodeKind === "project";
    const startEditing = useCallback(() => {
      setEditing(true);
      requestAnimationFrame(() => {
        titleRef.current?.setContentEditable(true);
        titleRef.current?.focusEnd();
      });
    }, []);
    const canDrag = meta.nodeKind === "project-item" && Boolean(meta.projectItemId);
    const dragItem: IDragItem | null =
      canDrag && meta.projectItemId && meta.projectItem
        ? {
            itemId: meta.projectItemId,
            parentId: meta.parentId || meta.projectId,
            isRoot: Boolean(meta.isRoot),
            path: meta.path,
            children: meta.projectItem.children,
            parentChildren: meta.parentChildren,
          }
        : null;

    const [{ isDragging }, drag] = useDrag(
      () => ({
        type: sidebarDragType,
        item: dragItem,
        canDrag: () => Boolean(dragItem),
        collect: monitor => ({
          isDragging: monitor.isDragging(),
        }),
      }),
      [dragItem]
    );

    if (!isProject) {
      drag(nodeRef);
    }

    useEffect(() => {
      if (!editing) return;
      const finishEditing = () => {
        const nextTitle = titleRef.current?.getValue().trim();
        setEditing(false);
        titleRef.current?.setContentEditable(false);
        if (nextTitle) onRename(meta, nextTitle);
      };
      window.addEventListener("mindmap:canvas-pointer-down", finishEditing);
      return () => {
        window.removeEventListener("mindmap:canvas-pointer-down", finishEditing);
      };
    }, [editing, meta, onRename]);

    const content = (
      <div
        ref={nodeRef}
        data-project-mindmap-root={isProject ? "true" : undefined}
        data-project-mindmap-node-id={meta.nodeId}
        data-project-mindmap-item-id={meta.projectItemId}
        className={classnames(
          "relative -m-3 flex items-center gap-2 whitespace-nowrap px-4 py-3 outline-offset-4",
          isDragging && "opacity-50",
          activeDropPlacement?.indicator === "inside" &&
            activeDropPlacement.referenceNodeId === meta.nodeId &&
            "outline-accent-text rounded outline outline-2"
        )}
        onContextMenu={event => {
          if (!isProject) {
            event.stopPropagation();
          }
        }}
      >
        <span className="flex h-5 w-5 flex-none items-center justify-center text-[16px]">
          {isProject ? (
            <FolderOpen className="size-4" strokeWidth={1.75} />
          ) : (
            getItemIcon(
              meta.projectItem?.projectItemType,
              Boolean(meta.projectItem?.children.length)
            )
          )}
        </span>
        {isProject ? (
          <div className="text-sm leading-6 font-semibold whitespace-nowrap">{meta.title}</div>
        ) : (
          <div
            onDoubleClick={event => {
              event.stopPropagation();
              startEditing();
            }}
          >
            <EditText
              key={`${meta.projectItemId}-${meta.title}`}
              ref={titleRef}
              defaultValue={meta.title}
              contentEditable={editing}
              className="text-sm leading-6 font-medium whitespace-nowrap outline-none"
              onPressEnter={() => {
                const nextTitle = titleRef.current?.getValue().trim();
                setEditing(false);
                titleRef.current?.setContentEditable(false);
                if (nextTitle) onRename(meta, nextTitle);
              }}
              onBlur={() => {
                if (!editing) return;
                const nextTitle = titleRef.current?.getValue().trim();
                setEditing(false);
                titleRef.current?.setContentEditable(false);
                if (nextTitle) onRename(meta, nextTitle);
              }}
            />
          </div>
        )}
      </div>
    );

    if (isProject) return content;

    return (
      <ProjectMindMapItemActions
        content={content}
        meta={meta}
        activeItemId={activeItemId}
        reloadTree={reloadTree}
        refreshProject={refreshProject}
        startEditing={startEditing}
      />
    );
  }
);

MindMapNodeContent.displayName = "MindMapNodeContent";

const ProjectMindMapNodeActions = memo(
  ({
    node,
    context,
    addMenuItems,
    onAddMenuClick,
  }: {
    node: MindMapNodeData;
    context: MindMapNodeActionContext;
    addMenuItems: MenuEntryList;
    onAddMenuClick: ProjectMindMapViewProps["onAddMenuClick"];
  }) => {
    const { t } = useProjectsI18n();
    const meta = node.meta as ProjectMindMapNodeMeta;
    const isProject = meta.nodeKind === "project";
    const [open, setOpen] = useState(false);
    const sideClass =
      context.actionSide === "left"
        ? context.hasFoldIndicator
          ? "-left-9"
          : "-left-4"
        : context.hasFoldIndicator
          ? "-right-11"
          : "-right-6";

    useEffect(() => {
      if (!open) return;
      const closeMenu = () => setOpen(false);
      window.addEventListener("mindmap:canvas-pointer-down", closeMenu);
      return () => {
        window.removeEventListener("mindmap:canvas-pointer-down", closeMenu);
      };
    }, [open]);

    return (
      <Menu
        open={open}
        onOpenChange={setOpen}
        align="end"
        trigger={
          <button
            type="button"
            data-mindmap-interactive
            title={t(isProject ? "add.root" : "add.child")}
            aria-label={t(isProject ? "add.root" : "add.child")}
            className={classnames(
              // 按钮落在节点外侧的画布上，配色跟应用主题走（不能用节点文字色，那是相对节点底色算的）
              "bg-surface ring-line-1 text-ink-2 hover:bg-hover hover:text-ink-1 absolute top-1/2 z-10 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-[11px] opacity-0 ring-1 transition-opacity group-hover/mindmap-node:opacity-100",
              open && "opacity-100",
              sideClass
            )}
          >
            <Plus className="size-4" strokeWidth={1.75} />
          </button>
        }
      >
        {renderMenuEntries(addMenuItems, key => {
          setOpen(false);
          onAddMenuClick(key, isProject ? undefined : meta.projectItemId);
        })}
      </Menu>
    );
  }
);

ProjectMindMapNodeActions.displayName = "ProjectMindMapNodeActions";

const ProjectMindMapView = (props: ProjectMindMapViewProps) => {
  const {
    project,
    treeData,
    activeItemId,
    databaseName,
    cards,
    whiteboards,
    addMenuItems,
    onAddMenuClick,
    refreshProject,
    reloadTree,
    initialPan,
    initialZoom,
    onViewportChange,
  } = props;
  void cards;
  void whiteboards;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dropPlacement, setDropPlacement] = useState<MindMapDropPlacement | null>(null);
  const { navigator } = usePage();
  const { commands, connectionId } = useDatabaseCommands(metadataCommands, databaseName);
  // 折叠态与树视图共用 projectTreeExpandedStore（值为「是否展开」，
  // 订阅 open 记录驱动导图数据重算）
  const getOpen = useProjectTreeExpandedStore(state => state.getOpen);
  const setOpen = useProjectTreeExpandedStore(state => state.setOpen);
  const openVersion = useProjectTreeExpandedStore(state => state.open);
  const mindMapData = useMemo(
    () =>
      buildProjectMindMapData(project, treeData, (itemId, path) => {
        return getOpen(databaseName, itemId) ?? path.length === 1;
      }),
    [databaseName, openVersion, project, treeData, getOpen]
  );
  const projectItemEventBus = useMemo(() => defaultProjectItemEventBus.createEditor(), []);
  const { moveProjectItem } = useProjectTreeOperations({
    projectId: project.id,
    treeData,
    refreshProject,
  });
  const [, drop] = useDrop<IDragItem>(
    () => ({
      accept: sidebarDragType,
      hover: (item, monitor) => {
        const nextPlacement = getMindMapDropPlacement({
          clientOffset: monitor.getClientOffset(),
          container: containerRef.current,
          treeData,
          rootId: project.id,
          nodeSelector: PROJECT_NODE_SELECTOR,
          rootSelector: PROJECT_ROOT_SELECTOR,
          dragItem: item,
        });
        setDropPlacement(
          isDropPlacementAllowed(nextPlacement, item, treeData) ? nextPlacement : null
        );
      },
      canDrop: (item, monitor) => {
        const placement = getMindMapDropPlacement({
          clientOffset: monitor.getClientOffset(),
          container: containerRef.current,
          treeData,
          rootId: project.id,
          nodeSelector: PROJECT_NODE_SELECTOR,
          rootSelector: PROJECT_ROOT_SELECTOR,
          dragItem: item,
        });
        return isDropPlacementAllowed(placement, item, treeData);
      },
      drop: (item, monitor) => {
        if (monitor.didDrop()) return;
        const placement =
          dropPlacement ||
          getMindMapDropPlacement({
            clientOffset: monitor.getClientOffset(),
            container: containerRef.current,
            treeData,
            rootId: project.id,
            nodeSelector: PROJECT_NODE_SELECTOR,
            rootSelector: PROJECT_ROOT_SELECTOR,
            dragItem: item,
          });
        if (!placement || !isDropPlacementAllowed(placement, item, treeData)) {
          setDropPlacement(null);
          return;
        }
        const dropTargetId =
          placement.referenceNodeId && treeData.nodeMap.get(placement.referenceNodeId)?.item.id;
        void (async () => {
          await moveProjectItem({
            dragItem: item,
            dropTargetId: dropTargetId || item.itemId,
            dropTargetParentId: placement.parentId,
            dropTargetIsRoot: placement.parentIsRoot,
            dragPosition: EDragPosition.Top,
            insertParentId: placement.parentId,
            insertParentIsRoot: placement.parentIsRoot,
            insertIndex: placement.insertIndex,
          });
          await reloadTree({ silent: true });
          setDropPlacement(null);
        })();
      },
    }),
    [dropPlacement, moveProjectItem, project.id, reloadTree, treeData]
  );

  drop(containerRef);

  const selectedNodeIds = activeItemId
    ? (treeData.itemNodeMap.get(activeItemId) || []).map(node => getProjectMindMapNodeId(node))
    : [getProjectMindMapRootId(project.id)];
  const dropGuide = useMemo(
    () =>
      buildMindMapDropGuide({
        placement: dropPlacement,
        container: containerRef.current,
        nodeSelector: PROJECT_NODE_SELECTOR,
        rootSelector: PROJECT_ROOT_SELECTOR,
      }),
    [dropPlacement]
  );

  const handleRename = async (meta: ProjectMindMapNodeMeta, title: string) => {
    if (!meta.projectItem || title === meta.projectItem.title) return;
    const updated = await commands.updateProjectItemMetadata({
      id: meta.projectItem.id,
      title,
    });
    if (
      !updated ||
      currentCommandScope()?.databaseName?.replace(/\.db$/, "") !==
        databaseName.replace(/\.db$/, "") ||
      getDatabaseConnection(databaseName)?.connectionId !== connectionId
    )
      return;
    projectItemEventBus.publishProjectItemEvent("project-item:updated", updated);
  };

  return (
    <div
      ref={containerRef}
      className="relative h-full min-h-0 overflow-hidden rounded-md border border-transparent"
    >
      <MindMap
        data={mindMapData}
        cacheNamespace={`project-${project.id}`}
        selectedNodeIds={selectedNodeIds}
        interactionMode="editable"
        initialPan={initialPan}
        initialZoom={initialZoom}
        onViewportChange={onViewportChange}
        onNodeFoldChange={(nodeId, _direction, folded) => {
          const projectItemId = parseProjectMindMapItemId(nodeId);
          if (!projectItemId) return;
          setOpen(databaseName, projectItemId, !folded);
        }}
        className="group"
        onNodeClick={nodeId => {
          const projectItemId = parseProjectMindMapItemId(nodeId);
          if (!projectItemId) {
            navigator.push("project-detail", { id: project.id });
            return;
          }
          navigator.push("project-detail", { id: project.id, itemId: projectItemId });
        }}
        renderNodeContent={node => (
          <MindMapNodeContent
            node={node}
            onRename={handleRename}
            reloadTree={reloadTree}
            activeItemId={activeItemId}
            refreshProject={refreshProject}
            activeDropPlacement={dropPlacement}
          />
        )}
        renderNodeActions={(node, context) => (
          <ProjectMindMapNodeActions
            node={node}
            context={context}
            addMenuItems={addMenuItems}
            onAddMenuClick={onAddMenuClick}
          />
        )}
      />
      {dropGuide && (
        <svg
          className="pointer-events-none absolute top-0 left-0 z-20"
          width={dropGuide.width}
          height={dropGuide.height}
        >
          <path
            d={dropGuide.d}
            stroke="var(--tau-accent-text)"
            strokeWidth={3}
            strokeLinecap="round"
            fill="none"
          />
        </svg>
      )}
    </div>
  );
};

export default ProjectMindMapView;

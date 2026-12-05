import { readingTranslator, useReadingI18n } from "../reading.i18n";
import { memo, useState, useEffect, useCallback } from "react";
import { Descendant } from "slate";
import { ChevronRight, FileText, Folder, FolderInput } from "lucide-react";
import { Button, Dialog, DialogBody, Loading, cn, toast, useEdgeFade } from "@tau/ui";
import { getProjectList } from "@/commands/project";
import {
  addRootProjectItem,
  addChildProjectItem,
  createSharedProjectItemFromContent,
} from "@/commands/project";
import { getContentById } from "@/commands";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import { recordLineage } from "@/commands/lineage";
import type { LineageNode } from "@/entity/lineage";
import { getContentLength } from "@/utils";
import { EProjectItemType } from "@/types/project";
import type { CreateProjectItem, Project, ProjectItem } from "@/types/project";
import { buildProjectTree } from "@/components/PublishSelector/utils/treeBuilder";

import type { DocTreeNode } from "@/components/PublishSelector/types";

interface InsertNoteToTreeModalProps {
  mode: "project";
  open: boolean;
  noteTitle: string;
  noteContent: Descendant[];
  contracts?: import("@tau/db-schema/content-contracts").ContentContractDictionary;
  sourceContentId?: number | null;
  /** copy：复制一份正文成新文档；shared-content：与来源共用正文（投影） */
  insertMode?: "copy" | "shared-content";
  /** copy 时的来源实体：复制出的文档记谱系 derived */
  source?: LineageNode;
  onCancel: () => void;
  /** 新建的项目文档；宿主未返回条目时为 null */
  onSuccess: (createdItem: ProjectItem | null) => void;
}

/** 行基础样式：30px 行高、7px 圆角；层级靠缩进，不画连接线 */
const rowClass = (active: boolean) =>
  cn(
    "text-tau-meta flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] pr-2 outline-none",
    "focus-visible:shadow-[var(--tau-focus-ring)]",
    active ? "bg-selected text-ink-1" : "text-ink-2 hover:bg-hover hover:text-ink-1"
  );

// 递归树节点组件
const TreeNodeItem = memo<{
  node: DocTreeNode;
  selectedNodeId: number | null;
  onSelect: (id: number) => void;
  depth?: number;
}>(({ node, selectedNodeId, onSelect, depth = 0 }) => {
  const { t } = useReadingI18n();
  const title = !node.title ? t("tree.itemUntitled", { id: node.id }) : node.title;
  const [expanded, setExpanded] = useState(true);
  const isSelected = selectedNodeId === node.id;
  const hasChildren = node.children.length > 0;
  const Icon = hasChildren ? Folder : FileText;

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        title={title}
        className={rowClass(isSelected)}
        style={{ paddingLeft: depth * 16 + 4 }}
        onClick={() => onSelect(node.id)}
        onKeyDown={e => {
          if (e.key === "Enter" && e.target === e.currentTarget) onSelect(node.id);
        }}
      >
        {hasChildren ? (
          <span
            role="button"
            aria-label={expanded ? t("tree.collapse") : t("tree.expand")}
            aria-expanded={expanded}
            className="text-ink-3 hover:text-ink-1 grid size-4 shrink-0 place-items-center"
            onClick={e => {
              e.stopPropagation();
              setExpanded(!expanded);
            }}
          >
            <ChevronRight
              className={cn(
                "ease-tau-out size-3.5 transition-transform duration-150",
                expanded && "rotate-90"
              )}
              strokeWidth={1.75}
            />
          </span>
        ) : (
          <span className="size-4 shrink-0" />
        )}
        <Icon
          className={cn("size-[14px] shrink-0", isSelected ? "text-ink-2" : "text-ink-3")}
          strokeWidth={1.75}
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </div>
      {expanded &&
        node.children.map(child => (
          <TreeNodeItem
            key={child.id}
            node={child}
            selectedNodeId={selectedNodeId}
            onSelect={onSelect}
            depth={depth + 1}
          />
        ))}
    </div>
  );
});

TreeNodeItem.displayName = "TreeNodeItem";

const InsertNoteToTreeModal = memo<InsertNoteToTreeModalProps>(
  ({
    mode,
    open,
    noteTitle,
    noteContent,
    contracts,
    sourceContentId = null,
    insertMode = "copy",
    source,
    onCancel,
    onSuccess,
  }) => {
    const { t } = useReadingI18n();
    const [projects, setProjects] = useState<Project[]>([]);
    const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);
    const [treeNodes, setTreeNodes] = useState<DocTreeNode[]>([]);
    const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);
    const [loading, setLoading] = useState(false);
    const [treeLoading, setTreeLoading] = useState(false);
    const [inserting, setInserting] = useState(false);
    const [entityListEl, setEntityListEl] = useState<HTMLDivElement | null>(null);
    const [treeEl, setTreeEl] = useState<HTMLDivElement | null>(null);
    useEdgeFade(entityListEl);
    useEdgeFade(treeEl);

    useEffect(() => {
      if (!open) return;
      setLoading(true);

      getProjectList()
        .then(allProjects => {
          // 项目即文档树（数据库 / Vibe Learning 已拆为独立模块），只需过掉归档
          setProjects(allProjects.filter(p => !p.archived));
        })
        .catch(() => toast.error(readingTranslator.t("tree.loadFailed")))
        .finally(() => setLoading(false));
    }, [open, mode]);

    useEffect(() => {
      if (!open) {
        setSelectedEntityId(null);
        setTreeNodes([]);
        setSelectedNodeId(null);
      }
    }, [open]);

    // 当前 mode 对应的列表
    const entityList = projects;

    // 选择项目，加载文档树
    const handleSelectEntity = useCallback(async (entity: Project) => {
      setSelectedEntityId(entity.id);
      setSelectedNodeId(null);
      setTreeLoading(true);
      try {
        const nodes = await buildProjectTree(entity as Project);
        setTreeNodes(nodes);
      } catch {
        setTreeNodes([]);
      } finally {
        setTreeLoading(false);
      }
    }, []);

    // 确认插入
    const handleConfirm = useCallback(async () => {
      if (!selectedEntityId) return;
      const scope = captureMaterialActionScope();
      const commands = bindDatabaseCommands(
        {
          getContentById,
          createSharedProjectItemFromContent,
          addChildProjectItem,
          addRootProjectItem,
          recordLineage,
        },
        scope
      );
      setInserting(true);
      try {
        let created: ProjectItem | null;
        if (insertMode === "shared-content") {
          if (!sourceContentId) {
            throw new Error("缺少共享内容 ID");
          }

          const title = noteTitle || `答案 #${sourceContentId}`;

          created = await commands.createSharedProjectItemFromContent({
            sourceContentId,
            projectId: selectedEntityId,
            parentProjectItemId: selectedNodeId,
            title,
          });
          if (isMaterialActionActive(scope)) toast.success(t("tree.mounted"));
        } else {
          let contentToInsert = noteContent;
          let sourceContracts = contracts;
          if (sourceContentId) {
            const contentData = await commands.getContentById(sourceContentId);
            if (contentData) {
              contentToInsert = contentData.content;
              sourceContracts = contentData.contracts;
            }
          }
          const count = getContentLength(contentToInsert);

          const newItem: CreateProjectItem = {
            title: noteTitle || "VL 笔记",
            content: contentToInsert,
            contracts: sourceContracts,
            children: [],
            refType: "",
            refId: 0,
            projectItemType: EProjectItemType.Document,
            count,
            whiteboardContentId: 0,
          };
          [, created] = selectedNodeId
            ? await commands.addChildProjectItem(selectedNodeId, newItem)
            : await commands.addRootProjectItem(selectedEntityId, newItem);
          if (source && created) {
            await commands.recordLineage({
              src: source,
              dst: { kind: "project-item", id: created.id },
              relation: "derived",
            });
          }
          if (isMaterialActionActive(scope)) toast.success(t("tree.inserted"));
        }
        if (isMaterialActionActive(scope)) onSuccess(created);
      } catch (error) {
        console.error("Failed to insert note:", error);
        if (isMaterialActionActive(scope))
          toast.error(
            insertMode === "shared-content" ? t("tree.mountFailed") : t("tree.insertFailed")
          );
      } finally {
        setInserting(false);
      }
    }, [
      selectedEntityId,
      selectedNodeId,
      contracts,
      t,
      noteTitle,
      noteContent,
      sourceContentId,
      insertMode,
      source,
      onSuccess,
    ]);

    const actionText = insertMode === "shared-content" ? t("tree.create") : t("tree.insert");

    return (
      <Dialog
        open={open}
        onOpenChange={next => {
          if (!next) onCancel();
        }}
        width={680}
        locked={inserting}
        icon={<FolderInput className="size-4" strokeWidth={1.75} />}
        title={insertMode === "shared-content" ? t("tree.createTitle") : t("tree.insertTitle")}
        footer={
          <>
            <Button variant="secondary" size="sm" disabled={inserting} onClick={onCancel}>
              {t("cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={inserting}
              disabled={!selectedEntityId}
              onClick={handleConfirm}
            >
              {actionText}
            </Button>
          </>
        }
      >
        <DialogBody>
          {/* 左右布局：左侧项目，右侧插入位置 */}
          <div className="flex h-[400px] gap-3">
            {/* 左侧：项目列表 */}
            <div className="border-line-2 flex w-56 shrink-0 flex-col gap-1.5 border-r pr-3">
              <span className="text-ink-2 text-[12px]">{t("tree.projects")}</span>
              <div
                ref={setEntityListEl}
                className="edge-fade-scroll scrollbar-inset min-h-0 flex-1 overflow-y-auto"
              >
                {loading ? (
                  <Loading minHeight={0} />
                ) : entityList.length === 0 ? (
                  <p className="text-tau-sm text-ink-3 py-10 text-center">{t("tree.empty")}</p>
                ) : (
                  <div className="flex flex-col gap-px">
                    {entityList.map(entity => {
                      const title = entity.title || `#${entity.id}`;
                      return (
                        <div
                          key={entity.id}
                          role="button"
                          tabIndex={0}
                          title={title}
                          className={cn(rowClass(selectedEntityId === entity.id), "pl-2")}
                          onClick={() => handleSelectEntity(entity)}
                          onKeyDown={e => {
                            if (e.key === "Enter" && e.target === e.currentTarget)
                              handleSelectEntity(entity);
                          }}
                        >
                          <span className="min-w-0 flex-1 truncate">{title}</span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* 右侧：文档树 */}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="text-ink-2 text-[12px]">{t("tree.location")}</span>
              <div
                ref={setTreeEl}
                className="edge-fade-scroll scrollbar-inset min-h-0 flex-1 overflow-y-auto"
              >
                {!selectedEntityId ? (
                  <p className="text-tau-sm text-ink-3 py-10 text-center">
                    {t("tree.chooseProject")}
                  </p>
                ) : treeLoading ? (
                  <Loading minHeight={0} />
                ) : (
                  <div className="flex flex-col gap-px">
                    {/* 根目录选项 */}
                    <div
                      role="button"
                      tabIndex={0}
                      className={rowClass(selectedNodeId === null)}
                      style={{ paddingLeft: 4 }}
                      onClick={() => setSelectedNodeId(null)}
                      onKeyDown={e => {
                        if (e.key === "Enter" && e.target === e.currentTarget)
                          setSelectedNodeId(null);
                      }}
                    >
                      <span className="size-4 shrink-0" />
                      <Folder
                        className={cn(
                          "size-[14px] shrink-0",
                          selectedNodeId === null ? "text-ink-2" : "text-ink-3"
                        )}
                        strokeWidth={1.75}
                      />
                      <span className="min-w-0 flex-1 truncate">{t("tree.root")}</span>
                    </div>
                    {/* 文档树节点 */}
                    {treeNodes.map(node => (
                      <TreeNodeItem
                        key={node.id}
                        node={node}
                        selectedNodeId={selectedNodeId}
                        onSelect={setSelectedNodeId}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </DialogBody>
      </Dialog>
    );
  }
);

InsertNoteToTreeModal.displayName = "InsertNoteToTreeModal";

export default InsertNoteToTreeModal;

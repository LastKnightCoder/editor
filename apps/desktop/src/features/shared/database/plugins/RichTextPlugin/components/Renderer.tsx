import React, { memo, useState, useRef, useEffect } from "react";
import { Button, ConfirmDialog, toast } from "@tau/ui";
import { FileText, Folder, Plus, StickyNote, X } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { useMemoizedFn } from "ahooks";
import { v4 as uuid } from "uuid";
import { ColumnDef } from "@tau/database";
import { RichTextPluginValue, RichTextItem } from "../types";
import { ContentEditDialog } from "@/components/ContentEditDialog";
import { createPendingContent } from "@/commands/content";
import { buildCardFromContent, isContentIsCard } from "@/commands/card";
import { useSharedDatabaseI18n } from "@/features/shared/database/i18n";
import { defaultCardEventBus } from "@/utils";
import { Descendant } from "slate";

interface RichTextRendererProps {
  value: RichTextPluginValue;
  column: ColumnDef;
  theme: "light" | "dark";
  readonly: boolean;
  onCellValueChange: (newValue: RichTextPluginValue) => void;
}

const RichTextRenderer: React.FC<RichTextRendererProps> = memo(
  ({ value, readonly, onCellValueChange }) => {
    const { t } = useSharedDatabaseI18n();
    const richTextList = Array.isArray(value) ? value : [];

    const [editModalVisible, setEditModalVisible] = useState(false);
    const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
    const [currentEditingContentId, setCurrentEditingContentId] = useState<number | null>(null);
    const [currentEditingTitle, setCurrentEditingTitle] = useState("");
    const [confirmDeleteItem, setConfirmDeleteItem] = useState<RichTextItem | null>(null);
    // 正在编辑的文档是否已是卡片（决定是否提供「转为卡片」）
    const [editingIsCard, setEditingIsCard] = useState(true);
    const [buildingCard, setBuildingCard] = useState(false);
    const [creating, setCreating] = useState(false);

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const creatingRef = useRef(false);
    const mountedRef = useRef(true);
    const richTextListRef = useRef(richTextList);
    richTextListRef.current = richTextList;

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    const getTypeIcon = (type: RichTextItem["type"]) => {
      const iconProps = "w-4 h-4";
      switch (type) {
        case "card":
          return <StickyNote className={`${iconProps} text-accent`} strokeWidth={1.75} />;
        case "article":
          return <FileText className={`${iconProps} text-ok`} strokeWidth={1.75} />;
        case "project-item":
        case "document": // 历史知识库单元格值：contentId 迁移中不变，仅显示类型过期，按项目条目归并
          return <Folder className={`${iconProps} text-warn`} strokeWidth={1.75} />;
        case "custom":
        default:
          return <FileText className={`${iconProps} text-ink-3`} strokeWidth={1.75} />;
      }
    };

    const handleItemClick = useMemoizedFn((item: RichTextItem) => {
      setCurrentEditingContentId(item.contentId);
      setCurrentEditingTitle(item.title);
      setEditModalVisible(true);
    });

    const handleDeleteItem = useMemoizedFn((itemId: string, e: React.MouseEvent) => {
      e.stopPropagation();

      const itemToDelete = richTextList.find(item => item.id === itemId);
      if (!itemToDelete) return;
      setConfirmDeleteItem(itemToDelete);
    });

    const handleConfirmDelete = useMemoizedFn(async () => {
      const itemToDelete = confirmDeleteItem;
      if (!itemToDelete) return;
      try {
        // 正文引用由数据表保存时按差集维护，这里只更新单元格值
        const newValue = richTextList.filter(item => item.id !== itemToDelete.id);
        onCellValueChange(newValue);
        toast.success(t("editor.toast.deleted"));
      } catch (error) {
        console.error("删除文档失败:", error);
        toast.error(t("editor.toast.deleteFailed"));
      }
    });

    // 新建单元格内独立富文本文档（同步 ref 防连点并发覆盖）
    const handleCreateDocument = useMemoizedFn(async () => {
      if (readonly || creatingRef.current) return;
      creatingRef.current = true;
      setCreating(true);
      try {
        const emptyContent: Descendant[] = [
          {
            type: "paragraph",
            children: [{ type: "formatted", text: "" }],
          },
        ];
        // 以待回收状态创建正文，保存进表时由主进程按差集 retain
        const contentId = await createPendingContent(emptyContent, 0);
        if (!mountedRef.current) return;

        if (contentId) {
          const newRichTextItem: RichTextItem = {
            id: uuid(),
            contentId,
            title: t("editor.edit.titlePlaceholder"),
            type: "custom",
          };

          const newValue = [...richTextListRef.current, newRichTextItem];
          onCellValueChange(newValue);

          setCurrentEditingContentId(contentId);
          setCurrentEditingTitle(newRichTextItem.title);
          setEditModalVisible(true);

          toast.success(t("editor.toast.created"));
        }
      } catch (error) {
        if (mountedRef.current) {
          console.error("创建文档失败:", error);
          toast.error(t("editor.toast.createFailed"));
        }
      } finally {
        creatingRef.current = false;
        if (mountedRef.current) setCreating(false);
      }
    });

    const handleEditSave = useMemoizedFn((title: string) => {
      const newValue = richTextList.map(item =>
        item.contentId === currentEditingContentId ? { ...item, title: title || item.title } : item
      );
      onCellValueChange(newValue);
    });

    const handleWheel = useMemoizedFn((e: React.WheelEvent) => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollLeft += e.deltaY;
      }
    });

    useEffect(() => {
      if (!editModalVisible || !currentEditingContentId) return;
      let cancelled = false;
      setEditingIsCard(true);
      isContentIsCard(currentEditingContentId).then(res => {
        if (!cancelled) setEditingIsCard(res);
      });
      return () => {
        cancelled = true;
      };
    }, [editModalVisible, currentEditingContentId]);

    const handleBuildCard = useMemoizedFn(async () => {
      if (!currentEditingContentId) return;
      setBuildingCard(true);
      try {
        const card = await buildCardFromContent(currentEditingContentId);
        handleTypeChange("card");
        setEditingIsCard(true);
        defaultCardEventBus.createEditor().publishCardEvent("card:created", card);
        toast.success(t("editor.toast.toCardDone"));
      } catch (error) {
        console.error("转为卡片失败:", error);
        toast.error(t("editor.toast.toCardFailed"));
      } finally {
        setBuildingCard(false);
      }
    });

    const handleTypeChange = useMemoizedFn((type: string) => {
      const newValue = richTextList.map(item =>
        item.contentId === currentEditingContentId
          ? { ...item, type: type as RichTextItem["type"] }
          : item
      );
      onCellValueChange(newValue);
    });

    return (
      <div className="relative h-full w-full items-center" onWheel={handleWheel}>
        <div
          className="scrollbar-hide flex h-full w-full overflow-x-auto px-2 py-1"
          ref={scrollContainerRef}
        >
          <div
            className="flex flex-1 items-center gap-2"
            style={{
              scrollbarWidth: "none",
              msOverflowStyle: "none",
            }}
          >
            {richTextList.map(item => (
              <motion.div
                key={item.id}
                className="border-line-1 bg-surface hover:bg-hover rounded-tau-sm group relative flex min-w-0 flex-none cursor-pointer items-center gap-2 overflow-visible border px-2 py-1 transition-colors"
                onMouseEnter={() => setHoveredItemId(item.id)}
                onMouseLeave={() => setHoveredItemId(null)}
                onClick={() => handleItemClick(item)}
              >
                <div className="flex flex-none items-center">{getTypeIcon(item.type)}</div>

                <span className="text-ink-1 text-tau-sm max-w-24 truncate" title={item.title}>
                  {item.title}
                </span>

                <AnimatePresence>
                  {!readonly && hoveredItemId === item.id && (
                    <motion.div
                      initial={{ scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={{ scale: 0, opacity: 0 }}
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.9 }}
                      className="bg-danger text-ink-inverse absolute -top-1 -right-1 z-10 flex h-3 w-3 cursor-pointer items-center justify-center rounded-full shadow-lg"
                      onClick={e => handleDeleteItem(item.id, e)}
                    >
                      <X className="h-2 w-2" strokeWidth={2.5} />
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            ))}
          </div>
        </div>

        {/* 点 + 直接新建一段格内富文本 */}
        {!readonly && (
          <button
            type="button"
            disabled={creating}
            className="bg-hover hover:bg-press text-ink-2 hover:text-ink-1 rounded-tau-sm absolute top-1/2 right-1 flex -translate-y-1/2 cursor-pointer items-center gap-1 px-1.5 py-1 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={t("editor.add.aria")}
            onClick={() => void handleCreateDocument()}
          >
            <Plus className="h-4 w-4" strokeWidth={1.75} />
          </button>
        )}

        <ConfirmDialog
          open={confirmDeleteItem !== null}
          onOpenChange={open => {
            if (!open) setConfirmDeleteItem(null);
          }}
          title={t("editor.delete.title")}
          context={confirmDeleteItem?.title}
          impact={t("editor.delete.impact")}
          danger
          confirmText={t("editor.delete.confirm")}
          onConfirm={() => handleConfirmDelete()}
        />

        <ContentEditDialog
          open={editModalVisible && currentEditingContentId !== null}
          contentId={currentEditingContentId}
          heading={t("editor.edit.heading")}
          title={currentEditingTitle}
          titlePlaceholder={t("editor.edit.titlePlaceholder")}
          onTitleChange={title => {
            setCurrentEditingTitle(title);
            handleEditSave(title);
          }}
          footerActions={
            !editingIsCard && (
              <Button
                variant="secondary"
                size="sm"
                loading={buildingCard}
                loadingText={t("editor.edit.converting")}
                onClick={() => void handleBuildCard()}
              >
                {t("editor.edit.toCard")}
              </Button>
            )
          }
          onClose={() => setEditModalVisible(false)}
        />
      </div>
    );
  }
);

RichTextRenderer.displayName = "RichTextRenderer";

export default RichTextRenderer;

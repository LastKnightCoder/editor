import { useCardsI18n } from "../../i18n";
import { DesktopDatabase as Database } from "@/features/shared/database/DesktopDatabase";
import { memo, useMemo, useRef, useEffect } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import { getVideoDeleteImpact } from "@/commands/video-source";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { videoNoteShareTranslator } from "@/features/video-note-share/i18n";
import {
  DatabaseRef,
  ColumnDef,
  RowData,
  DatabaseData,
  DatabaseProps,
  DatabaseChange,
  FilterGroup,
  SelectOption,
  CreateDatabaseView,
  defineDatabaseExtension,
} from "@tau/database";
import { useCardDatabasePreferences } from "../../databasePreferences";
import { ICard, DataTableView } from "@/types";
import { toDatabaseView } from "@/features/shared/database/viewAdapter";
import CardLinksPlugin from "./plugins/CardLinksPlugin";
import type { CardLinksCellValue, LinkCellItem } from "./plugins/CardLinksPlugin/types";

/** 卡片库表格的连接列：经扩展注册，随桌面扩展一起装配进 Database */
const cardDatabaseExtension = defineDatabaseExtension({
  id: "tau.cards",
  create: () => ({ fieldTypes: [CardLinksPlugin] }),
});
const cardDatabaseExtensions = [cardDatabaseExtension] as const;
const deleteCommands = { getVideoDeleteImpact };
import { DateValue } from "@tau/database";
import useTheme from "@/hooks/useTheme";
import type { CardMetadataPatch } from "@/types/card";
import { cardTitle } from "@/utils/card-title";
import { useContentLinksByContentIds } from "@/features/context/queries";
import { extractInlineRefs } from "@/entity/inline-refs";
import { entityRefKey, type EntityRef } from "@/entity/ref";
import { ENTITY_KIND_META } from "@/features/context/model";
import { useEntityKindMetaResolver } from "@/components/EntityKind";
import { openEntity } from "@/services/open-content";

interface CardDatabaseViewProps {
  databaseName: string;
  cards: ICard[];
  tag?: string;
  /** 顶栏数据源搜索命中的卡片 ID 序列（null 表示未启用顶栏搜索）；表内自带搜索仍在其上叠加筛选 */
  searchCardIds?: readonly number[] | null;
  onCardClick: (card: ICard) => void;
  onOpenCreateCard: () => void;
  onDeleteCard: (cardId: number) => Promise<void>;
  onUpdateCard: (cardId: number, patch: CardMetadataPatch) => Promise<ICard>;
  /** 透传 Database：铺在页面纸上，去掉自身卡片外壳 */
  bare?: boolean;
}

function CardDatabaseViewInstance(props: CardDatabaseViewProps) {
  const { t } = useCardsI18n();
  const {
    databaseName,
    cards,
    tag = "",
    searchCardIds = null,
    onCardClick,
    onOpenCreateCard,
    onDeleteCard,
    onUpdateCard,
    bare,
  } = props;
  const { isDark } = useTheme();
  const { commands: scopedDelete } = useDatabaseCommands(deleteCommands, databaseName);
  const readDeleteImpact = useMemoizedFn(async (ids: readonly string[]) => {
    const chosen = new Set(ids);
    const selected = cards.filter(card => chosen.has(String(card.id)));
    const impacts = await Promise.all(
      [...new Set(selected.map(card => card.contentId))].map(id =>
        scopedDelete.getVideoDeleteImpact({ kind: "content", id })
      )
    );
    const total = impacts.reduce(
      (sum, impact) => ({
        retainedContents: sum.retainedContents + impact.retainedContents,
        sharedNotes: sum.sharedNotes + impact.sharedNotes,
        references: sum.references + impact.references,
      }),
      { retainedContents: 0, sharedNotes: 0, references: 0 }
    );
    return {
      bodyCount: selected.length,
      relationRowCount: 0,
      relationTables: [],
      details: [
        total.retainedContents ? videoNoteShareTranslator.t("delete.videoKeepsBody") : "",
        total.sharedNotes
          ? videoNoteShareTranslator.t("delete.sharedNotes", { count: total.sharedNotes })
          : "",
        total.references
          ? videoNoteShareTranslator.t("delete.videoReferences", { count: total.references })
          : "",
      ].filter(Boolean),
    };
  });

  const databaseRef = useRef<DatabaseRef>(null);
  const receivedViews = useRef<DataTableView[]>([]);

  const {
    views,
    activeViewId,
    columnWidths,
    setActiveViewId,
    addView,
    updateView,
    deleteView,
    reorderViews,
    setColumnWidth,
    initializeDefaultView,
  } = useCardDatabasePreferences(databaseName);

  useEffect(() => {
    initializeDefaultView();
  }, [initializeDefaultView]);

  const getCardText = useMemoizedFn((card: ICard) => cardTitle(card, 50));

  // 收集所有标签
  const allTags = useMemo(() => {
    const tagsSet = new Set<string>();
    cards.forEach(card => {
      card.tags.forEach(tag => tagsSet.add(tag));
    });
    return Array.from(tagsSet).sort();
  }, [cards]);

  const columns = useMemo((): ColumnDef[] => {
    const tagOptions = allTags.map(tag => ({
      id: tag,
      name: tag,
      color: "blue" as const,
    }));

    return [
      {
        id: "title",
        title: t("column.title"),
        type: "text",
        width: columnWidths["title"] || 300,
        isPrimary: true,
      },
      {
        id: "tags",
        title: t("column.tags"),
        type: "multiSelect",
        width: columnWidths["tags"] || 200,
        config: {
          options: tagOptions,
        },
      },
      {
        id: "links",
        title: t("column.links"),
        type: "card-links",
        width: columnWidths["links"] || 250,
        config: {
          onClickLink: (ref: EntityRef) => {
            if (ref.kind === "card") {
              const card = cards.find(c => c.id === ref.id);
              if (card) {
                onCardClick(card);
                return;
              }
            }
            openEntity(ref).catch(error =>
              toast.error(error instanceof Error ? error.message : t("open.failed"))
            );
          },
        },
      },
      {
        id: "create_time",
        title: t("column.createTime"),
        type: "date",
        width: columnWidths["create_time"] || 180,
        readonly: true,
      },
      {
        id: "update_time",
        title: t("column.updateTime"),
        type: "date",
        width: columnWidths["update_time"] || 180,
        readonly: true,
      },
    ];
  }, [allTags, cards, onCardClick, columnWidths, t]);

  /* 连接列的行值：显式 content_links（标题已解析）∪ 正文内联引用（只读） */
  const linksQuery = useContentLinksByContentIds(cards.map(card => card.contentId));
  const linksByContent = useMemo(() => {
    const map = new Map<number, LinkCellItem[]>();
    for (const group of linksQuery.data ?? [])
      map.set(
        group.contentId,
        group.targets.map(target => ({
          ref: target.ref,
          title: target.title,
          inlineOnly: false,
          contentId: target.contentId,
        }))
      );
    return map;
  }, [linksQuery.data]);

  const inlineRefsByCard = useMemo(
    () => new Map(cards.map(card => [card.id, extractInlineRefs(card.content)])),
    [cards]
  );
  // 链接缺文字时按类型名兜底；插件内容要先查出所属插件才知道它声明的类型名
  const kindMetaOf = useEntityKindMetaResolver(
    useMemo(
      () =>
        [...inlineRefsByCard.values()].flatMap(refs =>
          refs.flatMap(({ dst, snippet }) => (snippet.label ? [] : [dst]))
        ),
      [inlineRefsByCard]
    )
  );

  const rows = useMemo((): RowData[] => {
    return cards.map(card => {
      const explicit = linksByContent.get(card.contentId) ?? [];
      const seen = new Set(explicit.map(item => entityRefKey(item.ref)));
      const inline: LinkCellItem[] = [];
      for (const { dst, snippet, dstContentId } of inlineRefsByCard.get(card.id) ?? []) {
        const key = entityRefKey(dst);
        if (seen.has(key)) continue;
        seen.add(key);
        inline.push({
          ref: dst,
          title: snippet.label || `${kindMetaOf(dst, ENTITY_KIND_META[dst.kind]).label} #${dst.id}`,
          inlineOnly: true,
          contentId: dstContentId ?? null,
        });
      }
      const links: CardLinksCellValue = {
        self: { kind: "card", id: card.id },
        selfContentId: card.contentId,
        items: [...explicit, ...inline],
      };
      const row: RowData = {
        id: String(card.id),
        title: getCardText(card),
        tags: card.tags,
        links,
        create_time: {
          start: card.create_time,
          end: card.create_time,
        } as DateValue,
        update_time: {
          start: card.update_time,
          end: card.update_time,
        } as DateValue,
      };
      return row;
    });
  }, [cards, getCardText, linksByContent, inlineRefsByCard, kindMetaOf]);

  const currentView = useMemo(() => {
    return views.find(v => v.id === activeViewId);
  }, [views, activeViewId]);

  useEffect(() => {
    databaseRef.current?.dispatch({ type: "rows.receive", rows }, "external");
  }, [rows, currentView?.id]);

  useEffect(() => {
    const filters: FilterGroup = { id: "card-query", type: "group", logic: "and", children: [] };
    if (tag)
      filters.children.push({
        id: "tag",
        type: "condition",
        fieldId: "tags",
        operator: "包含任一",
        value: allTags.filter(value => value === tag || value.startsWith(tag + "/")),
      });
    databaseRef.current?.setQuery({
      filters,
      searchResults: searchCardIds === null ? null : searchCardIds.map(String),
    });
  }, [tag, allTags, searchCardIds, currentView?.id]);

  useEffect(() => {
    for (const column of columns) {
      if (column.config)
        databaseRef.current?.dispatch(
          { type: "column.configure", id: column.id, config: column.config },
          "external"
        );
    }
  }, [columns, currentView?.id]);

  // 视图配置
  const viewConfig = useMemo(() => {
    const currentColumnIds = columns.map(c => c.id);
    const currentRowIds = rows.map(r => r.id);

    if (!currentView) {
      const fallbackConfig = {
        columnOrder: currentColumnIds,
        rowOrder: currentRowIds,
        sorts: [],
        filters: null,
        groupBy: null,
      };
      return fallbackConfig;
    }

    const config = { ...currentView.config };

    // 如果 columnOrder 为空或与当前列不匹配，使用当前列顺序
    if (!config.columnOrder || config.columnOrder.length === 0) {
      config.columnOrder = currentColumnIds;
    } else {
      const validColumnOrder = config.columnOrder.filter(id => currentColumnIds.includes(id));
      currentColumnIds.forEach(id => {
        if (!validColumnOrder.includes(id)) {
          validColumnOrder.push(id);
        }
      });
      config.columnOrder = validColumnOrder;
    }

    // 同步 rowOrder
    if (!config.rowOrder || config.rowOrder.length === 0) {
      config.rowOrder = currentRowIds;
    } else {
      const validRowOrder = config.rowOrder.filter(id => currentRowIds.includes(id));
      currentRowIds.forEach(id => {
        if (!validRowOrder.includes(id)) {
          validRowOrder.push(id);
        }
      });
      config.rowOrder = validRowOrder;
    }

    const normalizedConfig = {
      ...config,
      sorts: config.sorts || [],
      filters: config.filters || null,
      groupBy: config.groupBy || null,
    };
    return normalizedConfig;
  }, [currentView, columns, rows]);

  const receiveViews = useMemoizedFn(() => {
    for (const previous of receivedViews.current) {
      if (!views.some(view => view.id === previous.id)) {
        databaseRef.current?.dispatch({ type: "view.remove", id: previous.id }, "external");
      }
    }
    for (const view of views) {
      databaseRef.current?.dispatch(
        {
          type: "view.receive",
          view: toDatabaseView(view.id === activeViewId ? { ...view, config: viewConfig } : view),
          activate: view.id === activeViewId,
        },
        "external"
      );
    }
    databaseRef.current?.dispatch(
      { type: "views.reorder", ids: views.map(view => view.id) },
      "external"
    );
    receivedViews.current = views;
  });
  useEffect(() => receiveViews(), [databaseName, views, activeViewId, receiveViews]);

  const receiveWidths = useMemoizedFn(() => {
    for (const column of columns) {
      const width = currentView?.config.columnWidths?.[column.id] ?? column.width;
      if (width !== undefined)
        databaseRef.current?.dispatch({ type: "column.resize", id: column.id, width }, "external");
    }
  });
  useEffect(
    () => receiveWidths(),
    [databaseName, columnWidths, currentView?.id, currentView?.config.columnWidths, receiveWidths]
  );

  const handleRowAdd = useMemoizedFn(() => {
    onOpenCreateCard();
  });

  const handleDataChange = useMemoizedFn(async (data: DatabaseData, change: DatabaseChange) => {
    const tagConfig = data.columns.find(column => column.id === "tags")?.config as
      | { options: SelectOption[] }
      | undefined;
    const tagNames = new Map((tagConfig?.options ?? []).map(option => [option.id, option.name]));
    for (const column of data.columns) {
      if (column.width !== undefined && columnWidths[column.id] !== column.width)
        setColumnWidth(column.id, column.width);
    }
    for (const row of change.rows.upsert) {
      const id = Number(row.id);
      const card = cards.find(card => card.id === id);
      if (!card) continue;
      const patch: CardMetadataPatch = {};
      if ("tags" in row)
        patch.tags = Array.isArray(row.tags)
          ? (row.tags as string[]).map(id => tagNames.get(id) ?? id)
          : [];
      if (!Object.keys(patch).length) continue;
      try {
        await onUpdateCard(id, patch);
      } catch (error) {
        console.error("Failed to update card:", error);
      }
    }
  });

  const handleViewConfigChange = useMemoizedFn(config => {
    if (activeViewId) {
      updateView(activeViewId, { config });
    }
  });

  const handleCreateView = useMemoizedFn(
    async (viewData: CreateDatabaseView): Promise<DataTableView | null> => {
      const newView: DataTableView = {
        id: Date.now(),
        tableId: 0,
        name: viewData.name,
        type: viewData.type,
        order: viewData.order,
        config: {
          columnOrder: columns.map(c => c.id),
          rowOrder: rows.map(r => r.id),
          sorts: [],
          filters: null,
          groupBy: null,
          ...(viewData.config || {}),
        },
        createTime: Date.now(),
        updateTime: Date.now(),
      };
      return addView(newView);
    }
  );

  const handleDeleteView = useMemoizedFn(async (viewId: number): Promise<number | null> => {
    deleteView(viewId);
    return viewId;
  });

  const handleRenameView = useMemoizedFn(
    async (viewId: number, name: string): Promise<DataTableView | null> => {
      const currentView = views.find(v => v.id === viewId);
      if (!currentView) {
        return null;
      }
      const nextView: DataTableView = {
        ...currentView,
        name,
      };
      updateView(viewId, { name });
      return nextView;
    }
  );

  const handleUpdateView = useMemoizedFn(
    async (
      viewId: number,
      updates: Parameters<NonNullable<DatabaseProps["onUpdateView"]>>[1]
    ): Promise<DataTableView | null> => {
      const currentView = views.find(v => v.id === viewId);
      if (!currentView) {
        return null;
      }

      const nextConfig = { ...currentView.config };
      let shouldUpdateConfig = false;

      // updates.viewOptions = 目标视图类型的专属配置；切换类型后只保留新类型子键
      if ("viewOptions" in updates) {
        const targetType = updates.type ?? currentView.type;
        nextConfig.viewOptions =
          updates.viewOptions !== undefined ? { [targetType]: updates.viewOptions } : undefined;
        shouldUpdateConfig = true;
      }

      const payload: Partial<DataTableView> = {};

      if (typeof updates.name === "string") {
        payload.name = updates.name;
      }

      if (updates.type) {
        payload.type = updates.type;
      }

      if (shouldUpdateConfig) {
        payload.config = nextConfig;
      }

      if (!payload.name && !payload.type && !payload.config) {
        return currentView;
      }

      updateView(viewId, payload);
      const nextView = {
        ...currentView,
        ...payload,
      } as DataTableView;
      return nextView;
    }
  );

  const handleReorderViews = useMemoizedFn(async (orderedIds: number[]) => {
    reorderViews(orderedIds);
  });

  const handleActiveViewIdChange = useMemoizedFn(async (viewId: number | null) => {
    setActiveViewId(viewId);
  });

  const handleRowDelete = useMemoizedFn(async (rowId: string) => {
    const cardId = Number(rowId);
    await onDeleteCard(cardId);
    databaseRef.current?.dispatch(
      { type: "rows.apply", changes: { upsert: [], remove: [rowId] } },
      "external"
    );
  });

  const validActiveViewId = useMemo(() => {
    const id = activeViewId || views[0]?.id || 0;
    return id;
  }, [activeViewId, views]);

  if (!currentView) {
    return null;
  }

  return (
    <div className={bare ? "h-full w-full" : "h-full w-full border border-transparent"}>
      <Database
        ref={databaseRef}
        bare={bare}
        columns={columns}
        data={rows}
        views={views}
        activeViewId={validActiveViewId}
        viewConfig={viewConfig}
        config={{
          allowAddColumn: false,
          allowDeleteColumn: false,
          allowAddRowInGroup: false,
        }}
        extensions={cardDatabaseExtensions}
        onDataChange={handleDataChange}
        onViewConfigChange={handleViewConfigChange}
        onRowAdd={handleRowAdd}
        onRowDelete={handleRowDelete}
        getRowDeleteImpact={readDeleteImpact}
        onCreateView={handleCreateView}
        onDeleteView={handleDeleteView}
        onRenameView={handleRenameView}
        onUpdateView={handleUpdateView}
        onReorderViews={handleReorderViews}
        onActiveViewIdChange={handleActiveViewIdChange}
        onRowDetailOpen={row => {
          const cardId = parseInt(row.id, 10);
          const card = cards.find(c => c.id === cardId);
          if (card) {
            onCardClick(card);
          }
        }}
        theme={isDark ? "dark" : "light"}
        readonly={false}
      />
    </div>
  );
}

function CardDatabaseView(props: CardDatabaseViewProps) {
  return <CardDatabaseViewInstance key={props.databaseName} {...props} />;
}

export default memo(CardDatabaseView);

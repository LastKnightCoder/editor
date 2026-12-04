import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ColumnDef, DatabaseData, DatabaseRef, RowData } from "@tau/database";
import { toast } from "@tau/ui";
import { createArticle } from "@/commands/article";
import { createCard } from "@/commands/card";
import { resolveEntitiesBatch, searchEntities } from "@/commands/entity";
import { off, on } from "@/electron";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { queryClient } from "@/queryClient";
import { openEntity } from "@/services/open-content";
import { openPage } from "@/services/page-navigation";
import { defaultCardEventBus } from "@/utils";
import {
  retainContentLinkTitleScope,
  syncContentLinkTitleCache,
  type ContentLinkHost,
} from "./ContentLinkHostContext";
import { sharedDatabaseTranslator } from "./i18n";
import { collectContentLinkRefs, contentLinkKey } from "./plugins/ContentLinkPlugin/model";
import type {
  ContentLinkItem,
  ContentLinkKind,
  ContentLinkRef,
  ResolvedContentLink,
} from "./plugins/ContentLinkPlugin/types";

const contentLinkCommands = {
  searchEntities,
  resolveEntitiesBatch,
};

const sameDatabase = (a: string | undefined, b: string) =>
  a?.replace(/\.db$/, "") === b.replace(/\.db$/, "");

const REFRESH_DEBOUNCE_MS = 400;

export function useDesktopContentLinks(
  columns: readonly ColumnDef[],
  rows: readonly RowData[],
  databaseName: string,
  instance: RefObject<DatabaseRef | null>,
  isCurrent: () => boolean
): ContentLinkHost {
  const { commands, connectionId } = useDatabaseCommands(contentLinkCommands, databaseName);
  const scope = `${databaseName}:${connectionId ?? ""}`;
  const [liveData, setLiveData] = useState<{
    binding: object;
    columns: readonly ColumnDef[];
    rows: readonly RowData[];
  }>();
  const [snapshot, setSnapshot] = useState<{
    binding: object;
    map: Map<string, ResolvedContentLink>;
  }>(() => ({ binding: commands, map: new Map() }));

  const activeColumns = liveData?.binding === commands ? liveData.columns : columns;
  const activeRows = liveData?.binding === commands ? liveData.rows : rows;
  const refs = useMemo(
    () => collectContentLinkRefs(activeColumns, activeRows),
    [activeColumns, activeRows]
  );
  const refsKey = useMemo(() => refs.map(contentLinkKey).sort().join(","), [refs]);
  const refsRef = useRef<ContentLinkRef[]>(refs);
  refsRef.current = refs;

  useEffect(() => {
    const releaseScope = retainContentLinkTitleScope(scope);
    setSnapshot({ binding: commands, map: new Map() });
    const db = instance.current;
    if (db) {
      setLiveData({ binding: commands, columns: db.getColumns(), rows: db.getRows() });
    }
    const unsubscribe = db?.subscribeData?.((data: DatabaseData) => {
      setLiveData(prev =>
        prev?.binding === commands && prev.columns === data.columns && prev.rows === data.rows
          ? prev
          : { binding: commands, columns: data.columns, rows: data.rows }
      );
    });
    return () => {
      unsubscribe?.();
      releaseScope();
    };
  }, [commands, instance, scope]);

  const readSeq = useRef(0);
  const fetchResolved = useCallback(
    async (targetRefs: ContentLinkRef[]) => {
      if (!targetRefs.length || !isCurrent()) return;
      const seq = ++readSeq.current;
      try {
        const fetched = await commands.resolveEntitiesBatch({ refs: targetRefs });
        if (!isCurrent() || seq !== readSeq.current) return;
        const map = new Map<string, ResolvedContentLink>(Object.entries(fetched));
        const titlesChanged = syncContentLinkTitleCache(scope, map);
        setSnapshot({ binding: commands, map });
        // 实时标题变更后显式重算表格投影（排序/筛选/分组），不污染撤销栈
        if (titlesChanged) {
          instance.current?.dispatch({ type: "projection.refresh" }, "external");
        }
      } catch (error) {
        if (isCurrent()) console.error("批量解析关联内容失败:", error);
      }
    },
    [commands, instance, isCurrent, scope]
  );

  useEffect(() => {
    if (!refsKey) {
      setSnapshot(prev => (prev.map.size ? { binding: commands, map: new Map() } : prev));
      return;
    }
    void fetchResolved(refsRef.current);
  }, [refsKey, commands, fetchResolved]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (!isCurrent() || !refsRef.current.length) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void fetchResolved(refsRef.current);
      }, REFRESH_DEBOUNCE_MS);
    };
    const handleChanged = (_: unknown, payload: { databaseName?: string }) => {
      if (!sameDatabase(payload?.databaseName, databaseName)) return;
      scheduleRefresh();
    };
    const handleVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh();
    };
    on("entity-context:changed", handleChanged);
    on("content:updated", handleChanged);
    document.addEventListener("visibilitychange", handleVisible);
    return () => {
      if (timer) clearTimeout(timer);
      off("entity-context:changed", handleChanged);
      off("content:updated", handleChanged);
      document.removeEventListener("visibilitychange", handleVisible);
    };
  }, [databaseName, isCurrent, fetchResolved]);

  const resolved = useMemo<ReadonlyMap<string, ResolvedContentLink>>(
    () => (snapshot.binding === commands ? snapshot.map : new Map()),
    [snapshot, commands]
  );

  const search = useCallback(
    async (kinds: ContentLinkKind[], keyword: string) => {
      if (!isCurrent() || !kinds.length) return [];
      return commands.searchEntities({
        kind: kinds.length === 1 ? kinds[0] : kinds,
        keyword: keyword.trim() || undefined,
        limit: 40,
      });
    },
    [commands, isCurrent]
  );

  const open = useCallback(
    async (item: ContentLinkItem) => {
      if (!isCurrent()) return;
      try {
        switch (item.kind) {
          case "card":
            await openEntity({ kind: "card", id: item.id });
            return;
          case "article":
            await openEntity({ kind: "article", id: item.id });
            return;
          case "project_item":
            await openEntity({ kind: "project-item", id: item.id });
            return;
          case "diary-moment":
            await openEntity({ kind: "diary-moment", id: item.id });
            return;
          case "white_board":
            openPage("whiteboard-detail", { id: item.id });
            return;
          case "pdf":
            openPage("pdf-detail", { pdfId: item.id });
            return;
        }
      } catch (error) {
        console.error("打开关联内容失败:", error);
        toast.error(sharedDatabaseTranslator.t("contentLink.openFailed"));
      }
    },
    [isCurrent]
  );

  const create = useCallback(
    async (kind: "card" | "article", rawTitle: string): Promise<ContentLinkItem | null> => {
      const title = rawTitle.trim();
      if (!title || !isCurrent()) return null;
      try {
        if (kind === "card") {
          const created = await createCard({
            tags: [],
            content: [{ type: "paragraph", children: [{ type: "formatted", text: title }] }],
            count: title.length,
            isTop: false,
          });
          if (!created?.id) return null;
          defaultCardEventBus.createEditor().publishCardEvent("card:created", created);
          const item: ContentLinkItem = { kind: "card", id: created.id, title };
          setSnapshot(prev => {
            const map = new Map(prev.binding === commands ? prev.map : []);
            map.set(contentLinkKey(item), {
              kind: "card",
              id: created.id,
              title,
              meta: "",
              missing: false,
            });
            syncContentLinkTitleCache(scope, map);
            return { binding: commands, map };
          });
          return item;
        }
        const created = await createArticle({
          title,
          author: "",
          tags: [],
          links: [],
          content: [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
          bannerBg: "",
          isTop: false,
          isDelete: false,
          count: 0,
        });
        if (!created?.id) return null;
        void queryClient.invalidateQueries({ queryKey: ["articles"] });
        const item: ContentLinkItem = { kind: "article", id: created.id, title };
        setSnapshot(prev => {
          const map = new Map(prev.binding === commands ? prev.map : []);
          map.set(contentLinkKey(item), {
            kind: "article",
            id: created.id,
            title,
            meta: "",
            missing: false,
          });
          syncContentLinkTitleCache(scope, map);
          return { binding: commands, map };
        });
        return item;
      } catch (error) {
        console.error("快捷新建关联内容失败:", error);
        toast.error(sharedDatabaseTranslator.t("contentLink.createFailed"));
        return null;
      }
    },
    [commands, isCurrent, scope]
  );

  return useMemo<ContentLinkHost>(
    () => ({ resolved, search, open, create }),
    [resolved, search, open, create]
  );
}

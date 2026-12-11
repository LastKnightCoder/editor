/**
 * 右侧辅助栏白板伴理视图（WhiteboardDock）：
 * - 复用 BoardCanvas / DocumentBoardCanvas（共享同一文档会话与协同同步），默认 50% 宽分屏；
 * - 注册高优先级活跃白板宿主（hostPriority = 10），使 AI 白板工具自动作用于右侧白板；
 * - 向 ActiveDockTargetStore 登记直落摘录回调，供左侧 PDF 浮条一键「直落右侧白板」。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  ChevronLeft,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  Presentation,
  X,
} from "lucide-react";
import { Button, IconButton, Loading, Menu, toast } from "@tau/ui";
import {
  ViewPortTransforms,
  defineWhiteboardExtension,
  placeExcerpt,
  useBoard,
  useReadonly,
  type WhiteboardExtension,
} from "@tau/whiteboard";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import type { AssistViewProps } from "@/app/assistViews";
import { useShellStore } from "@/app/shellStore";
import { useOverlayDismiss } from "@/page/PageProvider";
import { openPage } from "@/services/page-navigation";
import {
  useActiveDockTarget,
  type ActiveWhiteboardDockTarget,
  type EbookWhiteboardDropPayload,
} from "@/services/active-dock-target";
import { referenceWhiteboardEntity } from "@/commands/whiteboard-document";
import { bindDatabaseCommands } from "@/services/command-context";
import {
  captureMaterialActionScope,
  isMaterialActionActive,
} from "@/services/material-action-scope";
import { prepareWhiteboardImage } from "@/features/shared/whiteboard/media";
import { recordLineage } from "@/commands/lineage";
import {
  excerptFromAnnotation,
  registerPdfExcerptDropListener,
  setExcerptDrag,
} from "@/features/shared/whiteboard/components/Document/excerpt";
import useSettingStore from "@/stores/useSettingStore";
import { queryClient as appQueryClient } from "@/queryClient";
import type { Pdf, PdfAnnotation } from "@/types";
import { useWhiteboardDetail } from "../queries";
import { displayTitle } from "../format";
import { useWhiteboardI18n } from "../i18n";
import { BoardCanvas } from "./BoardCanvas";
import type { WhiteboardDockParams } from "../openInDock";

const WHITEBOARD_DOCK_HOST_PRIORITY = 10;

interface DockTargetBridgeConfig {
  open: boolean;
  whiteboardId: number;
  pageId: number;
  title: string;
  databaseName: string;
}

const WhiteboardDockBridgeContext = createContext<DockTargetBridgeConfig | null>(null);

function WhiteboardDockTargetLayer() {
  const board = useBoard();
  const readonly = useReadonly();
  const cfg = useContext(WhiteboardDockBridgeContext);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const identity = cfg ? `${cfg.open}:${cfg.databaseName}:${cfg.whiteboardId}:${cfg.pageId}` : "";
  const activationRef = useRef({ identity });
  if (activationRef.current.identity !== identity) activationRef.current = { identity };
  const dropCountRef = useRef(0);

  const recordPdfLineage = useCallback(
    (pdfId: number, current: DockTargetBridgeConfig, available: () => boolean) => {
      const scope = captureMaterialActionScope({ databaseName: current.databaseName });
      const commands = bindDatabaseCommands({ recordLineage }, scope);
      void commands
        .recordLineage({
          src: { kind: "pdf", id: pdfId },
          dst: { kind: "whiteboard", id: current.whiteboardId },
          relation: "derived",
        })
        .then(() => {
          void appQueryClient.invalidateQueries({
            queryKey: ["pdf-related", current.databaseName, pdfId],
          });
        })
        .catch(error => {
          if (available()) toast.error(error instanceof Error ? error.message : "关联摘录来源失败");
        });
    },
    []
  );

  useEffect(
    () =>
      registerPdfExcerptDropListener(board, pdfId => {
        const current = cfgRef.current;
        if (!current?.open) return;
        const scope = captureMaterialActionScope({ databaseName: current.databaseName });
        const activation = activationRef.current;
        const available = () =>
          activationRef.current === activation &&
          isMaterialActionActive(scope) &&
          cfgRef.current?.open === true &&
          cfgRef.current.whiteboardId === current.whiteboardId &&
          cfgRef.current.pageId === current.pageId;
        recordPdfLineage(pdfId, current, available);
      }),
    [board, recordPdfLineage]
  );

  const dropPdfExcerpt = useCallback(
    async (pdf: Pick<Pdf, "id" | "fileName">, record: PdfAnnotation, sourceTitle: string) => {
      const current = cfgRef.current;
      if (!current?.open || board.isDestroyed || board.readonly) return false;
      const scope = captureMaterialActionScope({ databaseName: current.databaseName });
      const commands = bindDatabaseCommands(
        { referenceWhiteboardEntity, prepareWhiteboardImage },
        scope
      );
      const activation = activationRef.current;
      const canSubmit = board.captureSubmission();
      const available = () =>
        canSubmit() &&
        activationRef.current === activation &&
        isMaterialActionActive(scope) &&
        cfgRef.current?.open === true &&
        cfgRef.current.whiteboardId === current.whiteboardId &&
        cfgRef.current.pageId === current.pageId;
      if (!available()) return false;

      let draft = excerptFromAnnotation(pdf, record, sourceTitle);
      if (getWhiteboardDocument(board)) {
        const entity = await commands
          .referenceWhiteboardEntity(current.databaseName, "pdf", pdf.id)
          .catch(() => null);
        if (!available()) return false;
        if (entity?.kind !== "pdf") {
          toast.error("同步 PDF 摘录到共享白板失败");
          return false;
        }
        draft = excerptFromAnnotation(pdf, record, sourceTitle, entity);
      }

      if (record.type === "area") {
        if (!record.areaData?.captureUrl) return false;
        try {
          draft = {
            ...draft,
            imageUrl: await commands.prepareWhiteboardImage(
              board,
              record.areaData.captureUrl,
              available
            ),
          };
        } catch (error) {
          if (available()) toast.error(error instanceof Error ? error.message : "准备截图失败");
          return false;
        }
        if (!available()) return false;
      }
      const vp = board.viewPort;
      const offset = (dropCountRef.current % 6) * 28;
      dropCountRef.current += 1;
      const element = placeExcerpt(board, draft, {
        at: {
          x: vp.minX + vp.width / 2 + offset,
          y: vp.minY + vp.height / 2 + offset,
        },
        align: "center",
      });
      ViewPortTransforms.centerElementsIfNotInViewPort(board, [element]);
      board.flashElement(element.id);
      recordPdfLineage(pdf.id, current, available);
      return true;
    },
    [board, recordPdfLineage]
  );

  const startPdfExcerptDrag = useCallback(
    (
      pdf: Pick<Pdf, "id" | "fileName">,
      record: PdfAnnotation,
      sourceTitle: string,
      event: DragEvent | React.DragEvent
    ) => {
      const current = cfgRef.current;
      if (!current?.open || board.isDestroyed || board.readonly) return event.preventDefault();
      if (record.type === "area" && !record.areaData?.captureUrl) return event.preventDefault();
      const excerpt = excerptFromAnnotation(pdf, record, sourceTitle);
      setExcerptDrag(event, {
        excerpt,
        localSource: {
          database: current.databaseName,
          annotationObjectId: record.annotation.id,
        },
        ...(record.type === "area" && record.areaData?.captureUrl
          ? { areaCaptureUrl: record.areaData.captureUrl }
          : {}),
      });
    },
    [board]
  );

  const dropEbookExcerpt = useCallback(
    async (payload: EbookWhiteboardDropPayload) => {
      const current = cfgRef.current;
      if (!current?.open || board.isDestroyed || board.readonly) return false;
      const scope = captureMaterialActionScope({ databaseName: current.databaseName });
      const commands = bindDatabaseCommands({ recordLineage }, scope);
      const activation = activationRef.current;
      const canSubmit = board.captureSubmission();
      const available = () =>
        canSubmit() &&
        activationRef.current === activation &&
        isMaterialActionActive(scope) &&
        cfgRef.current?.open === true &&
        cfgRef.current.whiteboardId === current.whiteboardId &&
        cfgRef.current.pageId === current.pageId;
      if (!available()) return false;

      const vp = board.viewPort;
      const offset = (dropCountRef.current % 6) * 28;
      dropCountRef.current += 1;
      const element = placeExcerpt(
        board,
        {
          quote: payload.quote,
          note: payload.note || undefined,
          color: payload.color,
          sourceTitle: payload.sourceTitle,
          source: {
            kind: "ebook",
            bookId: payload.bookId,
            annotationId: payload.annotationId,
            chapterIndex: payload.chapterIndex,
            chapterTitle: payload.chapterTitle,
            cfi: payload.cfi,
          },
        },
        {
          at: {
            x: vp.minX + vp.width / 2 + offset,
            y: vp.minY + vp.height / 2 + offset,
          },
          align: "center",
        }
      );
      ViewPortTransforms.centerElementsIfNotInViewPort(board, [element]);
      board.flashElement(element.id);

      void Promise.all([
        commands.recordLineage({
          src: { kind: "ebook", id: payload.bookId },
          dst: { kind: "whiteboard", id: current.whiteboardId },
          relation: "derived",
        }),
        ...(payload.annotationId
          ? [
              commands.recordLineage({
                src: { kind: "ebook-annotation", id: payload.annotationId },
                dst: { kind: "whiteboard", id: current.whiteboardId },
                relation: "excerpt_of",
              }),
            ]
          : []),
      ])
        .then(() => {
          void appQueryClient.invalidateQueries({
            queryKey: ["ebook-related", current.databaseName, payload.bookId],
          });
        })
        .catch(error => {
          if (available()) toast.error(error instanceof Error ? error.message : "关联摘录来源失败");
        });
      return true;
    },
    [board]
  );

  const target = useMemo<ActiveWhiteboardDockTarget | null>(() => {
    if (!cfg) return null;
    return {
      kind: "whiteboard",
      whiteboardId: cfg.whiteboardId,
      pageId: cfg.pageId,
      title: cfg.title,
      databaseName: cfg.databaseName,
      dropPdfExcerpt,
      ...(readonly ? {} : { startPdfExcerptDrag }),
      dropEbookExcerpt,
    };
  }, [cfg, readonly, dropPdfExcerpt, startPdfExcerptDrag, dropEbookExcerpt]);

  useActiveDockTarget(target, Boolean(cfg?.open));
  return null;
}

const WHITEBOARD_DOCK_EXTENSIONS: readonly WhiteboardExtension[] = [
  defineWhiteboardExtension({
    id: "tau.whiteboard-dock.target",
    create: () => ({
      layers: [
        {
          id: "tau.whiteboard-dock.target-layer",
          position: "outside",
          component: WhiteboardDockTargetLayer,
        },
      ],
    }),
  }),
];

export function WhiteboardDock({ open, onClose, back, entry, update }: AssistViewProps) {
  const { t } = useWhiteboardI18n();
  const params = entry.params as WhiteboardDockParams;
  const { board, loading } = useWhiteboardDetail(params.whiteboardId);
  const databaseName = useSettingStore(s => s.setting.database.active);
  const expanded = useShellStore(s => s.assistExpanded);
  const setExpanded = useShellStore(s => s.setAssistExpanded);
  useOverlayDismiss(() => setExpanded(false), open && expanded);

  const pages = useMemo(
    () => (board?.whiteboardContentList ?? []).map(p => ({ id: p.id, name: p.name })),
    [board]
  );

  const [selectedPageId, setSelectedPageId] = useState<number | undefined>(params.pageId);
  useEffect(() => {
    setSelectedPageId(params.pageId);
  }, [params.whiteboardId, params.pageId]);

  const activePageId = useMemo(() => {
    if (selectedPageId !== undefined && pages.some(p => p.id === selectedPageId)) {
      return selectedPageId;
    }
    const stored = board?.activeWhiteboardContentId;
    if (stored != null && pages.some(p => p.id === stored)) return stored;
    return pages[0]?.id ?? null;
  }, [selectedPageId, pages, board?.activeWhiteboardContentId]);

  const activePage = pages.find(p => p.id === activePageId);
  const shownTitle = board ? displayTitle(board, t) : "白板";

  const updateEntry = useRef(update);
  updateEntry.current = update;
  useEffect(() => {
    if (board) {
      updateEntry.current({
        label: shownTitle,
        params: {
          whiteboardId: params.whiteboardId,
          ...(activePageId != null ? { pageId: activePageId } : {}),
        },
      });
    }
  }, [board, shownTitle, params.whiteboardId, activePageId]);

  const bridgeConfig = useMemo<DockTargetBridgeConfig>(
    () => ({
      open,
      whiteboardId: params.whiteboardId,
      pageId: activePageId ?? 0,
      title: shownTitle,
      databaseName,
    }),
    [open, params.whiteboardId, activePageId, shownTitle, databaseName]
  );

  const openAsPage = () => {
    useShellStore.getState().closeAssist();
    openPage("whiteboard-detail", {
      id: params.whiteboardId,
      ...(activePageId != null ? { page: activePageId } : {}),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-line-2 flex h-12 flex-none items-center gap-0.5 border-b pr-2 pl-2">
        {back && (
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            title={`返回 ${back.label}`}
            onClick={back.go}
            className="mr-1 max-w-[9rem] flex-none px-2"
          >
            <span className="truncate">{back.label}</span>
          </Button>
        )}
        <div
          className="text-ink-1 flex min-w-0 flex-1 items-center gap-1.5 px-1.5"
          title={shownTitle}
        >
          <Presentation size={14} strokeWidth={1.75} className="text-ink-3 flex-none" />
          <span className="text-tau-sm truncate font-medium">{shownTitle}</span>
          {pages.length > 1 && activePage && (
            <Menu
              align="start"
              trigger={
                <button
                  type="button"
                  className="text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-6 max-w-[120px] items-center gap-0.5 rounded-[5px] px-1.5 transition-colors"
                >
                  <span className="truncate">{activePage.name}</span>
                  <ChevronDown size={12} strokeWidth={1.75} className="shrink-0 opacity-70" />
                </button>
              }
            >
              {pages.map(p => (
                <Menu.Item key={p.id} onSelect={() => setSelectedPageId(p.id)}>
                  {p.name}
                </Menu.Item>
              ))}
            </Menu>
          )}
        </div>
        <IconButton
          title="在页面中打开"
          aria-label="在页面中打开"
          className="size-7"
          disabled={!board}
          onClick={openAsPage}
        >
          <PanelRightOpen size={15} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          title={expanded ? "还原" : "放大"}
          aria-label={expanded ? "还原" : "放大"}
          className="size-7"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <Minimize2 size={15} strokeWidth={1.75} />
          ) : (
            <Maximize2 size={15} strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton title="关闭" aria-label="关闭" className="size-7" onClick={onClose}>
          <X size={16} strokeWidth={1.75} />
        </IconButton>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <Loading />
        ) : !board || activePageId == null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <span className="text-tau-body text-ink-1 font-medium">找不到这块白板</span>
            <span className="text-tau-meta text-ink-2">它可能已被删除或尚未初始化页面</span>
          </div>
        ) : (
          <WhiteboardDockBridgeContext.Provider value={bridgeConfig}>
            <BoardCanvas
              key={`${params.whiteboardId}:${activePageId}`}
              id={activePageId}
              standalone={false}
              hostPriority={WHITEBOARD_DOCK_HOST_PRIORITY}
              hostActive={open}
              extensions={WHITEBOARD_DOCK_EXTENSIONS}
            />
          </WhiteboardDockBridgeContext.Provider>
        )}
      </div>
    </div>
  );
}

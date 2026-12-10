import { documentReaderTranslator, useDocumentReaderI18n } from "../../reader.i18n";
/**
 * 摘录卡面：左侧高亮色条、原文快照、笔记，底部来源条（来源标题 · 第 n 页）。
 * 点来源条回到原文：来源卡在板上时展开它并定位到这条标注（原高亮闪两下），不在板上时打开 PDF 阅读页；
 * 来源 PDF 已删除时来源条显示「原文不可用」，不能跳转。
 */

import { memo, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMemoizedFn } from "ahooks";
import { CornerDownRight } from "lucide-react";
import { cn, toast } from "@tau/ui";
import {
  CANVAS_OVERLAY_ATTR,
  EXCERPT_CARD_RADIUS,
  EXCERPT_OPEN_SOURCE_EVENT,
  ViewPortTransforms,
  useBoard,
  type Board,
  type DocumentElement,
  type ExcerptElement,
} from "@tau/whiteboard";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { getPdfAnnotations, getPdfById } from "@/commands/pdf";
import { getEbookById } from "@/commands/ebook";
import { resolveWhiteboardEntity } from "@/commands/whiteboard-document";
import { bindDatabaseCommands } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { openPage } from "@/services/page-navigation";
import LocalImage from "@/components/LocalImage";
import { IResourceService } from "@tau/shared/host-services";
import { getActivePageChatContext } from "@/services/active-page-chat-context";
import { COLOR_SPECS } from "@/features/pdfs/reader/annotationModel";
import { EHighlightColor } from "@/types";
import { getDocumentReaderStore } from "./readerStore";

const swatchOf = (color?: string) =>
  COLOR_SPECS[(color as EHighlightColor) ?? EHighlightColor.Yellow]?.swatch ??
  COLOR_SPECS[EHighlightColor.Yellow].swatch;

/** 板上指向这份 PDF 的文档卡（优先有箭头连到摘录的那张） */
function findSourceCard(
  board: Board,
  excerpt: ExcerptElement,
  pdfId: number
): DocumentElement | null {
  const cards: DocumentElement[] = [];
  const visit = (nodes: readonly { type: string; children?: unknown[] }[]) => {
    for (const node of nodes) {
      const ref = (node as DocumentElement).entityRef;
      if (node.type === "document" && ref?.kind === "pdf" && ref.id === pdfId)
        cards.push(node as DocumentElement);
      if (node.children) visit(node.children as typeof nodes);
    }
  };
  visit(board.children);
  const linked = cards.find(card =>
    board.children.some(
      arrow =>
        arrow.type === "arrow" &&
        arrow.source?.bindId === card.id &&
        arrow.target?.bindId === excerpt.id
    )
  );
  return linked ?? cards[0] ?? null;
}

type PdfSource = Extract<ExcerptElement["source"], { kind: "pdf" }>;

async function resolveSourcePdf(board: Board, source: PdfSource, database: string) {
  if ("entity" in source) {
    return source.entity?.kind === "pdf" ? resolveWhiteboardEntity(database, source.entity) : null;
  }
  // 旧共享摘录只有创建者的行号，无法证明它和本机同号文件同源。
  if (getWhiteboardDocument(board)) return null;
  const commands = bindDatabaseCommands({ getPdfById }, { databaseName: database });
  return (await commands.getPdfById(source.pdfId).catch(() => null))?.id ?? null;
}

export async function openExcerptSource(board: Board, excerpt: ExcerptElement) {
  const source = excerpt.source;
  if (source?.kind === "ebook") {
    const database = useSettingStore.getState().setting.database.active;
    const commands = bindDatabaseCommands({ getEbookById }, { databaseName: database });
    const exists = await commands.getEbookById(source.bookId).catch(() => null);
    if (board.isDestroyed || database !== useSettingStore.getState().setting.database.active)
      return;
    if (!exists) return toast.info(documentReaderTranslator.t("excerpt.unavailable"));
    const activeEbook = getActivePageChatContext("ebook-detail");
    if (
      activeEbook &&
      activeEbook.kind === "ebook" &&
      activeEbook.entityId === source.bookId &&
      (!activeEbook.databaseName || activeEbook.databaseName === database)
    ) {
      if (source.annotationId && activeEbook.onNavigateEbookAnnotation?.(source.annotationId))
        return;
      if (
        activeEbook.onNavigateEbookCitation?.({
          bookId: source.bookId,
          chapterIndex: source.chapterIndex,
          chapterTitle: source.chapterTitle,
          cfi: source.cfi,
        })
      )
        return;
    }
    openPage("ebook-detail", {
      bookId: source.bookId,
      chapter: source.chapterIndex,
      ...(source.cfi ? { cfi: source.cfi } : {}),
      ...(source.annotationId ? { annotation: source.annotationId } : {}),
    });
    return;
  }
  if (source?.kind !== "pdf") return;
  const database = useSettingStore.getState().setting.database.active;
  const commands = bindDatabaseCommands({ getPdfAnnotations }, { databaseName: database });
  const pdfId = await resolveSourcePdf(board, source, database);
  if (board.isDestroyed || database !== useSettingStore.getState().setting.database.active) return;
  if (pdfId === null) return toast.info(documentReaderTranslator.t("excerpt.unavailable"));
  const annotationId =
    "entity" in source
      ? (await commands.getPdfAnnotations(pdfId)).find(
          record => record.annotation.id === source.annotationObjectId
        )?.id
      : source.annotationId;
  if (board.isDestroyed || database !== useSettingStore.getState().setting.database.active) return;
  const card = findSourceCard(board, excerpt, pdfId);
  if (!card) {
    // 若左侧前台正打开着同一篇 PDF（如 WhiteboardDock 伴理场景），优先原地跳页闪烁而不跳离页面
    const activePdf = getActivePageChatContext("pdf-detail");
    if (
      activePdf &&
      activePdf.kind === "pdf" &&
      activePdf.entityId === pdfId &&
      (!activePdf.databaseName || activePdf.databaseName === database)
    ) {
      if (annotationId && activePdf.onNavigatePdfAnnotation?.(annotationId)) return;
      if (source.page && activePdf.onNavigatePdfCitation?.({ pdfId, pageNumber: source.page }))
        return;
    }
    openPage("pdf-detail", {
      pdfId,
      page: source.page,
      ...(annotationId ? { annotation: annotationId } : {}),
    });
    return;
  }
  const store = getDocumentReaderStore(board);
  ViewPortTransforms.centerElementsIfNotInViewPort(board, [card]);
  board.select([card.id]);
  const focus = annotationId ? { annotationId, nonce: Date.now() } : null;
  // 已经开着同一张卡：只换定位；开着别的或没开：交给阅读层打开
  if (store.getState().openId === card.id) store.setState({ focus });
  else if (store.getState().openId) store.setState({ openId: card.id, focus });
  else {
    store.setState({ focus });
    board.emit("tau.document.open", card.id);
  }
}

function useSourceAlive(board: Board, excerpt: ExcerptElement) {
  const source = excerpt.source;
  const database = useSettingStore(state => state.setting.database.active);
  const reference =
    source?.kind === "pdf"
      ? "entity" in source
        ? source.entity
        : source.pdfId
      : source?.kind === "ebook"
        ? `ebook:${source.bookId}`
        : null;
  return useQuery({
    queryKey: ["whiteboard-excerpt-source", database, !!getWhiteboardDocument(board), reference],
    queryFn: async () => {
      if (source?.kind === "pdf") return (await resolveSourcePdf(board, source, database)) !== null;
      if (source?.kind === "ebook") {
        const commands = bindDatabaseCommands({ getEbookById }, { databaseName: database });
        return (await commands.getEbookById(source.bookId).catch(() => null)) !== null;
      }
      return true;
    },
    enabled: source?.kind === "pdf" || source?.kind === "ebook",
    staleTime: 60_000,
  }).data;
}

export const ExcerptCard = memo(({ element }: { element: ExcerptElement; sketch: boolean }) => {
  const { t } = useDocumentReaderI18n();
  const board = useBoard();
  const alive = useSourceAlive(board, element);
  const source = element.source;
  const open = useMemoizedFn(() => {
    if (alive === false) return toast.info(documentReaderTranslator.t("excerpt.unavailable"));
    void openExcerptSource(board, element).catch(() =>
      toast.error(documentReaderTranslator.t("excerpt.openFailed"))
    );
  });

  return (
    <div
      className="bg-surface shadow-paper relative flex size-full overflow-hidden"
      style={{ borderRadius: EXCERPT_CARD_RADIUS }}
    >
      <span aria-hidden className={cn("w-1 shrink-0", swatchOf(element.color))} />
      <div className="flex min-w-0 flex-1 flex-col px-3.5 pt-3 pb-2">
        {element.imageUrl ? (
          <LocalImage
            url={element.imageUrl}
            resolveResource={board.tryGetService(IResourceService)?.remoteResourceToLocal}
            alt={element.quote || element.sourceTitle}
            className="min-h-0 w-full flex-1 object-contain"
          />
        ) : (
          <p className="text-ink-1 line-clamp-5 min-h-0 flex-1 text-[14px] leading-relaxed">
            {element.quote || t("excerpt.empty")}
          </p>
        )}
        {element.note && (
          <p className="text-ink-2 border-line-1 mt-1.5 line-clamp-2 border-l-2 pl-2 text-[12.5px]">
            {element.note}
          </p>
        )}
        {source && (
          <button
            type="button"
            {...{ [CANVAS_OVERLAY_ATTR]: "" }}
            onClick={open}
            disabled={alive === false}
            className="text-ink-3 hover:text-accent-text disabled:hover:text-ink-3 mt-1.5 flex min-w-0 items-center gap-1 text-left text-[11.5px] disabled:cursor-default"
          >
            <CornerDownRight className="size-3 shrink-0" strokeWidth={1.75} />
            <span className="truncate">
              {alive === false
                ? t("excerpt.unavailable")
                : [
                    element.sourceTitle,
                    source.kind === "pdf"
                      ? t("pdf.page", { count: source.page })
                      : source.kind === "ebook"
                        ? source.chapterTitle || `Ch.${source.chapterIndex + 1}`
                        : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </span>
          </button>
        )}
      </div>
    </div>
  );
});
ExcerptCard.displayName = "ExcerptCard";

/** 画布层：属性条「回到原文」请求 */
export function ExcerptSourceLayer() {
  const board = useBoard();
  useEffect(() => {
    const onOpen = (id: string) => {
      const element = board.getElement(id);
      if (element?.type === "excerpt")
        void openExcerptSource(board, element as ExcerptElement).catch(() =>
          toast.error(documentReaderTranslator.t("excerpt.openFailed"))
        );
    };
    board.on(EXCERPT_OPEN_SOURCE_EVENT, onOpen);
    return () => board.off(EXCERPT_OPEN_SOURCE_EVENT, onOpen);
  }, [board]);
  return null;
}

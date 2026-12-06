import type { PageDestination } from "@embedpdf/engine";
import type { SearchCapability, SearchHit } from "@embedpdf/react/search";
import type { StageCapability } from "@embedpdf/react/stage";
import type { PdfCitationTarget } from "@/utils/pdfCitation";
import {
  EMPTY_JUMP_HISTORY,
  destinationPoint,
  pushJump,
  stepBack,
  stepForward,
  type JumpHistoryState,
  type JumpLocation,
} from "./jumpHistory";
import { readStagePosition, restoreStagePosition } from "./readingPosition";

export function createJumpNavigation({
  stage,
  search,
  pageIndices,
  sectionTitle,
  onHistoryChange,
  onCitationHit,
  onDestination,
}: {
  stage: StageCapability;
  search: SearchCapability;
  pageIndices: () => ReadonlyMap<number, number>;
  sectionTitle: (pageNumber: number) => string | undefined;
  onHistoryChange: (history: JumpHistoryState) => void;
  onCitationHit: (pageIndex: number, hit: SearchHit) => void;
  onDestination: (pageIndex: number, y: number) => void;
}) {
  let history = EMPTY_JUMP_HISTORY;
  let request = 0;

  const capture = (): JumpLocation => {
    const position = readStagePosition(stage, pageIndices());
    const pageNumber = position?.page ?? stage.getCurrentPageIndex() + 1;
    return {
      pageIndex: pageNumber - 1,
      pageNumber,
      x: position?.x ?? 0,
      y: position?.y ?? 0,
      viewRotation: position?.viewRotation ?? stage.getViewRotation(),
      section: sectionTitle(pageNumber),
    };
  };

  const publish = (next: JumpHistoryState) => {
    history = next;
    onHistoryChange(next);
  };

  const record = (pageIndex: number, y = 0, x = 0, origin = capture()) => {
    request += 1;
    publish(
      pushJump(history, origin, {
        pageIndex,
        pageNumber: pageIndex + 1,
        x,
        y,
        viewRotation: stage.getViewRotation(),
        section: sectionTitle(pageIndex + 1),
      })
    );
  };

  const restore = (target: JumpLocation | null) => {
    if (target) {
      restoreStagePosition(stage, { ...target, page: target.pageNumber }, "smooth");
    }
  };

  const back = () => {
    request += 1;
    const next = stepBack(history, capture());
    publish(next.state);
    restore(next.target);
  };

  const forward = () => {
    request += 1;
    const next = stepForward(history, capture());
    publish(next.state);
    restore(next.target);
  };

  const toDestination = (destination: PageDestination) => {
    const pageIndex = pageIndices().get(destination.page.objectNumber);
    if (pageIndex === undefined) return;
    const point = destinationPoint(destination);
    record(pageIndex, point.y, point.x);
    stage.reveal(destination.page, {
      rect: { ...point, width: 0, height: 0 },
      align: { y: 0.22 },
      behavior: "smooth",
    });
    onDestination(pageIndex, point.y);
  };

  const toCitation = async (target: PdfCitationTarget) => {
    const pageIndex = target.pageNumber - 1;
    if (pageIndex < 0 || pageIndex >= stage.getPageCount()) return;
    const origin = capture();
    const currentRequest = ++request;
    const preview = (target.previewText ?? "").replace(/\s+/g, " ").trim();
    let match: SearchHit | undefined;
    if (preview.length >= 4) {
      for (const length of [48, 24, 12]) {
        const snippet = preview.slice(0, length).trim();
        if (snippet.length < 4) continue;
        try {
          const hits = await search.findAll({ text: snippet }, { snippets: false });
          if (request !== currentRequest) return;
          match = hits.find(hit => hit.pageIndex === pageIndex && hit.segments.length > 0);
          if (match) break;
        } catch (error) {
          if (request !== currentRequest) return;
          console.warn("[pdf-reader] 引用文本定位失败", error);
          break;
        }
      }
    }
    if (request !== currentRequest) return;
    const rect = match ? (match.bounds ?? match.segments[0].rect) : undefined;
    record(pageIndex, rect?.y ?? 0, rect?.x ?? 0, origin);
    if (rect && match) {
      stage.reveal(pageIndex, { rect, align: { y: "center" }, behavior: "smooth" });
      onCitationHit(pageIndex, match);
    } else {
      stage.goToPage(pageIndex, { behavior: "instant" });
    }
  };

  /** 无显式页码时在全文档内按渐进片段搜索并闪烁定位；未命中时交由宿主回退。 */
  const toTextSearch = async (rawSnippet: string): Promise<"found" | "not_found" | "cancelled"> => {
    const normalized = rawSnippet.replace(/\s+/g, " ").trim();
    if (normalized.length < 4 || stage.getPageCount() <= 0) return "not_found";
    const origin = capture();
    const currentRequest = ++request;
    let match: SearchHit | undefined;
    for (const length of [48, 24, 12]) {
      const snippet = normalized.slice(0, length).trim();
      if (snippet.length < 4) continue;
      try {
        const hits = await search.findAll({ text: snippet }, { snippets: false });
        if (request !== currentRequest) return "cancelled";
        match = hits.find(hit => hit.segments.length > 0);
        if (match) break;
      } catch (error) {
        if (request !== currentRequest) return "cancelled";
        console.warn("[pdf-reader] 全文引用定位失败", error);
        return "not_found";
      }
    }
    if (request !== currentRequest) return "cancelled";
    if (!match) return "not_found";
    const rect = match.bounds ?? match.segments[0].rect;
    record(match.pageIndex, rect.y, rect.x, origin);
    stage.reveal(match.pageIndex, { rect, align: { y: "center" }, behavior: "smooth" });
    onCitationHit(match.pageIndex, match);
    return "found";
  };

  return {
    record,
    back,
    forward,
    toDestination,
    toCitation,
    toTextSearch,
    cancel: () => {
      request += 1;
    },
  };
}

import { useEffect, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import type { PageRef } from "@embedpdf/engine";
import type { Link, LinkCapability } from "@embedpdf/react/link";
import type { ExternalLinkHint, LinkPreviewTarget } from "./components/LinkPreviewCard";
import { classifyLinkUri } from "./jumpHistory";

const LINK_HOVER_OPEN_MS = 280;
const LINK_HOVER_CLOSE_MS = 160;

export function useLinkPreview({
  link,
  activeToolId,
  pageIndexOf,
  sectionTitle,
}: {
  link: LinkCapability;
  activeToolId: string | null;
  pageIndexOf: (page: PageRef) => number | undefined;
  sectionTitle: (pageNumber: number) => string | undefined;
}) {
  const [preview, setPreview] = useState<LinkPreviewTarget | null>(null);
  const [externalHint, setExternalHint] = useState<ExternalLinkHint | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimers = useMemoizedFn(() => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  });
  useEffect(() => clearTimers, [clearTimers]);
  useEffect(() => {
    if (activeToolId !== "pointer") {
      clearTimers();
      setExternalHint(null);
      setPreview(current => (current?.pinned ? current : null));
    }
  }, [activeToolId, clearTimers]);

  const enter = useMemoizedFn((page: PageRef, item: Link) => {
    clearTimers();
    setExternalHint(null);
    const resolution = link.resolve(item.target);
    setPreview(current =>
      current?.pinned || (resolution.kind === "destination" && current?.linkId === item.id)
        ? current
        : null
    );
    if (activeToolId !== "pointer") return;
    if (resolution.kind === "uri") {
      const classified = classifyLinkUri(resolution.uri);
      if (classified.kind !== "blocked") {
        setExternalHint({
          linkId: item.id,
          sourcePage: page,
          sourceBounds: item.bounds,
          host: classified.host,
          displayPath: classified.displayPath,
          isWeb: classified.kind === "web",
        });
      }
      return;
    }
    if (resolution.kind !== "destination" || preview?.pinned) return;
    const destPageIndex = pageIndexOf(resolution.destination.page);
    if (destPageIndex === undefined) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      setPreview({
        linkId: item.id,
        sourcePage: page,
        sourceBounds: item.bounds,
        destination: resolution.destination,
        destPageIndex,
        destSection: sectionTitle(destPageIndex + 1),
        pinned: false,
      });
    }, LINK_HOVER_OPEN_MS);
  });

  const leave = useMemoizedFn((linkId: string) => {
    clearTimers();
    setExternalHint(current => (current?.linkId === linkId ? null : current));
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setPreview(current =>
        current && !current.pinned && current.linkId === linkId ? null : current
      );
    }, LINK_HOVER_CLOSE_MS);
  });

  return { preview, setPreview, externalHint, setExternalHint, enter, leave, clearTimers };
}

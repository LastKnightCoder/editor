import { memo, type MouseEvent, type ReactNode } from "react";
import { useFocused, useSelected, type RenderElementProps } from "slate-react";
import { Tooltip, cn } from "@tau/ui";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { openVLCitationTarget } from "@/services/vlCitationNavigation";
import { formatVLCitationLocation } from "@/utils/vlCitation";
import type { VLCitationElement } from "../types";

const t = notebookTranslator.t;

interface VLCitationProps {
  attributes: RenderElementProps["attributes"];
  element: VLCitationElement;
  children: ReactNode;
}

export const VLCitation = memo(({ attributes, element, children }: VLCitationProps) => {
  useNotebookI18n();
  const selected = useSelected();
  const focused = useFocused();

  const locationText = formatVLCitationLocation({
    startLine: element.startLine,
    endLine: element.endLine,
    timeMs: element.timeMs,
    page: element.page,
  });

  const shortLabel = element.label?.trim()
    ? element.label.trim()
    : element.resourceName
      ? (() => {
          const clean = element.resourceName.replace(/\.[^.]+$/, "");
          return locationText
            ? `${clean.slice(0, 10)}${clean.length > 10 ? "…" : ""} · ${locationText}`
            : `${clean.slice(0, 12)}${clean.length > 12 ? "…" : ""}`;
        })()
      : locationText
        ? `#${element.resourceId} · ${locationText}`
        : `#${element.resourceId}`;

  const previewText =
    element.previewText && element.previewText !== element.label ? element.previewText : undefined;

  const handleClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();

    openVLCitationTarget({
      databaseName: element.databaseName,
      projectId: element.projectId,
      resourceId: element.resourceId,
      resourceName: element.resourceName,
      startLine: element.startLine,
      endLine: element.endLine,
      startOffset: element.startOffset,
      endOffset: element.endOffset,
      timeMs: element.timeMs,
      page: element.page,
      annotationId: element.annotationId,
      label: element.label,
      previewText: element.previewText,
    });
  };

  return (
    <span {...attributes} contentEditable={false} className="inline">
      <Tooltip
        placement="top"
        delay={200}
        content={
          <span className="block max-w-[280px]">
            <span className="mb-0.5 flex items-baseline justify-between gap-2 font-medium">
              <span className="truncate">
                {element.resourceName || element.label || `#${element.resourceId}`}
              </span>
              {locationText && (
                <span className="font-mono text-[11px] tabular-nums opacity-75">
                  {locationText}
                </span>
              )}
            </span>
            {previewText && <span className="line-clamp-3 block opacity-85">{previewText}</span>}
            <span className="mt-1 block text-[11px] opacity-65">{t("citation.jump")}</span>
          </span>
        }
      >
        <button
          type="button"
          className={cn(
            "rounded-tau-sm ease-tau-out text-tau-tiny mx-0.5 inline-flex translate-y-[-0.1em] cursor-pointer items-center px-1.5 py-px leading-none font-medium tabular-nums transition-colors duration-[140ms]",
            "bg-accent-soft text-accent-text hover:bg-selected",
            selected && focused && "ring-accent/60 ring-1 ring-offset-1"
          )}
          aria-label={[element.resourceName || shortLabel, locationText].filter(Boolean).join(" ")}
          onMouseDown={event => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={handleClick}
        >
          {shortLabel}
        </button>
      </Tooltip>
      {children}
    </span>
  );
});

VLCitation.displayName = "VLCitation";

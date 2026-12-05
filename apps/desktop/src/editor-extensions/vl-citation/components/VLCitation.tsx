import { memo, type MouseEvent, type ReactNode } from "react";
import { useFocused, useSelected, type RenderElementProps } from "slate-react";
import { Tooltip, cn, toast } from "@tau/ui";
import useSettingStore from "@/stores/useSettingStore";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import { useVLTaskStore } from "@/features/vibe-learning/views/VibeLearningView/tasks/store";
import { openPage } from "@/services/page-navigation";
import { isViewingPage } from "@/services/notifications/aiNotify";
import { formatVLCitationLocation, type VLCitationTarget } from "@/utils/vlCitation";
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

    const activeDb = useSettingStore.getState().setting.database.active;
    if (
      element.databaseName &&
      activeDb &&
      element.databaseName.replace(/\.db$/, "") !== activeDb.replace(/\.db$/, "")
    ) {
      toast.warning(t("citation.scopeMismatch"));
      return;
    }

    if (
      !element.projectId ||
      element.projectId <= 0 ||
      !element.resourceId ||
      element.resourceId <= 0
    ) {
      toast.info(t("citation.missing"));
      return;
    }

    const citation: VLCitationTarget = {
      databaseName: element.databaseName || activeDb,
      projectId: element.projectId,
      resourceId: element.resourceId,
      resourceName: element.resourceName,
      startLine: element.startLine,
      endLine: element.endLine,
      startOffset: element.startOffset,
      endOffset: element.endOffset,
      timeMs: element.timeMs,
      label: element.label,
      previewText: element.previewText,
    };

    useVLTaskStore.getState().requestOpen(element.projectId, {
      kind: "citation",
      citation,
    });

    if (!isViewingPage("vibe-learning-detail", params => Number(params.id) === element.projectId)) {
      openPage("vibe-learning-detail", { id: element.projectId });
    }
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

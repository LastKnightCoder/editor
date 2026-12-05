import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Plus, X } from "lucide-react";
import { getNavigator } from "../router";
import { toast } from "./toast";
import * as tauri from "../services/tauri";
import {
  ContentLinkPickerSheet,
  type ContentLinkPickerResult,
} from "../features/cards/editorExtensions/ContentLinkPickerSheet";

export function MobileNoteLinksCard({
  ownerType,
  ownerId,
  titleLabel,
  addLabel,
  emptyLabel,
  removeLabel,
  kindLabels,
  openErrorLabel,
  readonly = false,
  className = "",
}: {
  ownerType: "todo" | "event";
  ownerId: number;
  titleLabel: string;
  addLabel: string;
  emptyLabel: string;
  removeLabel: string;
  kindLabels: Record<string, string>;
  openErrorLabel: string;
  readonly?: boolean;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);
  const queryKey = ["mobile-note-links", ownerType, ownerId] as const;

  const { data: links = [] } = useQuery({
    queryKey,
    queryFn: () =>
      ownerType === "todo" ? tauri.todoNoteLinkList(ownerId) : tauri.calendarNoteLinkList(ownerId),
    enabled: ownerId > 0,
    staleTime: 15_000,
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey });

  const handleSelect = async (picked: ContentLinkPickerResult) => {
    setPickerOpen(false);
    const payload = {
      ownerId,
      contentId: picked.contentId,
      title: picked.contentTitle,
      type: picked.contentType,
    };
    if (ownerType === "todo") {
      await tauri.todoNoteLinkAdd(payload);
    } else {
      await tauri.calendarNoteLinkAdd(payload);
    }
    refresh();
  };

  const handleRemove = async (linkId: number) => {
    if (ownerType === "todo") {
      await tauri.todoNoteLinkRemove(linkId);
    } else {
      await tauri.calendarNoteLinkRemove(linkId);
    }
    refresh();
  };

  if (ownerId <= 0) return null;

  return (
    <>
      <div className={`bg-surface shadow-card rounded-[20px] px-4 py-3.5 ${className}`}>
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="text-ink-3 text-[12px] font-extrabold tracking-[0.6px]">
            {titleLabel}
            {links.length > 0 ? ` · ${links.length}` : ""}
          </span>
          {!readonly && (
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="border-line-1 bg-surface text-ink-2 inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11.5px] font-bold active:scale-95"
            >
              <Plus size={12} strokeWidth={2.3} />
              {addLabel}
            </button>
          )}
        </div>

        {links.length === 0 ? (
          <div className="text-ink-3 py-1 text-[12.5px]">{emptyLabel}</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {links.map(link => (
              <div
                key={link.id}
                className="bg-surface border-line-2 flex items-center gap-2.5 rounded-[12px] border px-3 py-2.5"
              >
                <button
                  type="button"
                  onClick={() => {
                    void tauri
                      .getContentDetail(link.contentId)
                      .then(() =>
                        getNavigator().push("contentDetail", {
                          contentId: link.contentId,
                          contentTitle: link.title ?? "",
                          contentType: link.type ?? "",
                        })
                      )
                      .catch(() => toast({ type: "error", text: openErrorLabel }));
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                >
                  <span className="text-ink-2 border-line-2 grid h-6 w-6 shrink-0 place-items-center rounded-[7px] border">
                    <FileText size={12.5} strokeWidth={1.85} />
                  </span>
                  <span className="text-ink-1 min-w-0 flex-1 truncate text-[13px] font-semibold">
                    {link.title || `#${link.contentId}`}
                  </span>
                  {link.type && (
                    <span className="bg-hover text-ink-3 border-line-2 shrink-0 rounded-[5px] border px-1.5 py-0.5 text-[10.5px] font-medium">
                      {kindLabels[link.type] ?? kindLabels.content}
                    </span>
                  )}
                </button>
                {!readonly && (
                  <button
                    type="button"
                    aria-label={removeLabel}
                    onClick={() => void handleRemove(link.id)}
                    className="text-ink-3 hover:text-ink-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                  >
                    <X size={13} strokeWidth={2} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <ContentLinkPickerSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={picked => void handleSelect(picked)}
      />
    </>
  );
}

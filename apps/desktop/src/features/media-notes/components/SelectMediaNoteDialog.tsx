/**
 * 项目内「关联已有音视频」弹窗（与 SelectPdfDialog 同构）：
 * 支持视频/音频筛选、自绘标签下拉、关键词搜索、多选与「已在项目中」灰显防重复。
 */

import { useEffect, useMemo, useState } from "react";
import { AudioLines, Search, Video } from "lucide-react";
import { Button, Checkbox, Dialog, DialogBody, Input, Loading, Select, cn } from "@tau/ui";
import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import type { MediaNoteEntry } from "@/types/media-note";
import {
  formatMediaDuration,
  matchesTagPrefix,
  watchStatusLabel,
  type MediaKindFilter,
} from "../model";
import { useMediaNoteLibrary, useMediaNoteTagTree } from "../queries";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";

export function SelectMediaNoteDialog({
  open,
  projectId,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  projectId?: number;
  onConfirm: (entries: MediaNoteEntry[]) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useMediaNoteI18n();
  const { databaseName, connectionId } = useMediaNoteCommands();
  const { items, isLoading } = useMediaNoteLibrary();
  const { allTags } = useMediaNoteTagTree();
  const [kind, setKind] = useState<MediaKindFilter>("all");
  const [tag, setTag] = useState<string>("__all__");
  const [query, setQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedKeys(new Set());
    setQuery("");
    setKind("all");
    setTag("__all__");
  }, [open, databaseName, connectionId]);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(item => {
      if (item.watchStatus === "archived") return false;
      if (kind !== "all" && item.kind !== kind) return false;
      if (tag !== "__all__" && !matchesTagPrefix(item.tags, tag)) return false;
      if (q) {
        const hay = [item.title, item.author, item.venue, item.tags.join(" ")]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, kind, tag, query]);

  const selectedEntries = useMemo(
    () =>
      items.filter(
        item =>
          selectedKeys.has(item.key) &&
          !item.linkedProjects.some(project => project.id === projectId)
      ),
    [items, selectedKeys, projectId]
  );

  const toggle = (entry: MediaNoteEntry, alreadyInProject: boolean) => {
    if (alreadyInProject) return;
    setSelectedKeys(prev => {
      const next = new Set(prev);
      if (next.has(entry.key)) next.delete(entry.key);
      else next.add(entry.key);
      return next;
    });
  };

  const handleConfirm = async () => {
    if (submitting || selectedEntries.length === 0) return;
    setSubmitting(true);
    try {
      await onConfirm(selectedEntries);
    } finally {
      setSubmitting(false);
    }
  };

  const tagOptions = useMemo(
    () => [
      { value: "__all__", label: t("library.picker.allTags") },
      ...allTags.map(path => ({ value: path, label: path })),
    ],
    [allTags, t]
  );

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onCancel()}
      title={t("library.picker.title")}
      width={600}
      locked={submitting}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-ink-3 text-[11.5px]">{t("library.picker.hint")}</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" disabled={submitting} onClick={onCancel}>
              {t("library.action.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={selectedEntries.length === 0}
              onClick={() => void handleConfirm()}
            >
              {t("library.picker.confirm", { count: selectedEntries.length })}
            </Button>
          </div>
        </div>
      }
    >
      <DialogBody className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="border-line-1 bg-surface rounded-tau-sm inline-flex border p-0.5">
            {(["all", "video", "audio"] as const).map(k => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={cn(
                  "h-6 cursor-pointer rounded-[6px] px-2.5 text-xs transition-colors",
                  kind === k
                    ? "bg-selected text-accent-text font-medium"
                    : "text-ink-2 hover:text-ink-1"
                )}
              >
                {k === "all"
                  ? t("library.filter.all")
                  : k === "video"
                    ? t("library.kind.video")
                    : t("library.kind.audio")}
              </button>
            ))}
          </div>

          <Select<string>
            size="sm"
            aria-label={t("library.picker.allTags")}
            value={tag}
            options={tagOptions}
            onValueChange={setTag}
          />

          <div className="relative flex min-w-[160px] flex-1 items-center">
            <Search className="text-ink-3 pointer-events-none absolute left-2.5 size-3.5" />
            <Input
              size="sm"
              className="w-full pl-7"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t("library.search.placeholder")}
            />
          </div>
        </div>

        <div className="border-line-1 bg-surface rounded-tau-md flex max-h-[330px] flex-col gap-1.5 overflow-y-auto border p-1.5">
          {isLoading ? (
            <Loading minHeight={120} />
          ) : candidates.length === 0 ? (
            <div className="text-ink-3 py-10 text-center text-xs">{t("library.picker.empty")}</div>
          ) : (
            candidates.map(entry => {
              const already =
                projectId != null && entry.linkedProjects.some(p => p.id === projectId);
              const selected = !already && selectedKeys.has(entry.key);
              return (
                <div
                  key={entry.key}
                  role="option"
                  aria-selected={selected}
                  aria-disabled={already}
                  tabIndex={already ? -1 : 0}
                  onKeyDown={event => {
                    if (event.key === " " || event.key === "Enter") {
                      event.preventDefault();
                      toggle(entry, already);
                    }
                  }}
                  onClick={() => toggle(entry, already)}
                  className={cn(
                    "flex min-h-[56px] shrink-0 items-center gap-2.5 rounded-tau-sm border border-transparent px-3 py-2.5 transition-colors",
                    already
                      ? "bg-hover/50 cursor-not-allowed opacity-55"
                      : selected
                        ? "bg-selected border-accent/25 cursor-pointer"
                        : "hover:bg-hover cursor-pointer"
                  )}
                >
                  <Checkbox checked={selected} disabled={already} readOnly tabIndex={-1} />
                  <span className="border-line-1 bg-surface text-ink-2 grid size-7 shrink-0 place-items-center rounded-[7px] border">
                    {entry.kind === "video" ? (
                      <Video className="size-3.5" />
                    ) : (
                      <AudioLines className="size-3.5" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-ink-1 truncate text-[12.5px] font-medium">
                      {entry.title}
                    </div>
                    <div className="text-ink-3 mt-0.5 truncate text-[11px] tabular-nums">
                      {[
                        entry.author || entry.venue || entry.sourceLabel,
                        formatMediaDuration(entry.durationMs),
                        `${t("library.info.noteCount")}: ${entry.noteCount}`,
                      ].join(" · ")}
                    </div>
                  </div>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      already ? "bg-info-soft text-info" : "bg-hover text-ink-2"
                    )}
                  >
                    {already
                      ? t("library.picker.inProject")
                      : watchStatusLabel(entry.watchStatus, entry.kind)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}

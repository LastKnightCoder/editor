import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, FolderOpen, Plus, X } from "lucide-react";
import { Button, Dialog, DialogBody, Input, Select, Textarea, toast } from "@tau/ui";
import { selectFile } from "@/commands";
import type { MediaNoteEntry, MediaWatchStatus } from "@/types/media-note";
import { normalizeTags } from "@/utils/tags";
import {
  mediaSourceLabel,
  formatMediaDuration,
  watchStatusLabel,
  type MediaTagNode,
} from "../model";
import { useMediaNoteMutations } from "../queries";
import { MediaTagPicker } from "./MediaTagPicker";

const STATUSES: MediaWatchStatus[] = ["unwatched", "watching", "done", "archived"];

export function MediaInfoDialog({
  entry,
  open,
  tree,
  onOpenChange,
  onRequestDelete,
}: {
  entry: MediaNoteEntry | null;
  open: boolean;
  tree: MediaTagNode[];
  onOpenChange: (open: boolean) => void;
  onRequestDelete?: (entry: MediaNoteEntry) => void;
}) {
  useMediaNoteI18n();
  const mutations = useMediaNoteMutations();
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [venue, setVenue] = useState("");
  const [memo, setMemo] = useState("");
  const [status, setStatus] = useState<MediaWatchStatus>("unwatched");
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const initial = useRef<MediaNoteEntry | null>(null);

  useEffect(() => {
    if (!open || !entry) {
      initial.current = null;
      return;
    }
    if (initial.current?.key === entry.key) return;
    initial.current = entry;
    setTitle(entry.title);
    setAuthor(entry.author);
    setVenue(entry.venue);
    setMemo(entry.memo);
    setStatus(entry.watchStatus);
    setTags(entry.tags);
  }, [open, entry]);

  if (!entry) return null;

  const handleSave = async () => {
    setSaving(true);
    try {
      const baseline = initial.current ?? entry;
      await mutations.patchMeta(
        { kind: entry.kind, id: entry.id },
        {
          ...(title !== baseline.title ? { title: title.trim() || baseline.title } : {}),
          ...(author !== baseline.author ? { author } : {}),
          ...(venue !== baseline.venue ? { venue } : {}),
          ...(memo !== baseline.memo ? { memo } : {}),
          ...(status !== baseline.watchStatus ? { watchStatus: status } : {}),
          ...(JSON.stringify(tags) !== JSON.stringify(baseline.tags)
            ? { tags: normalizeTags(tags, { hierarchical: true }) }
            : {}),
        }
      );
      toast.success(mediaNoteT("library.info.saved"));
      onOpenChange(false);
    } catch {
      toast.error(mediaNoteT("library.info.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const handleRelink = async () => {
    const picked = await selectFile({
      filters: [
        {
          name:
            entry.kind === "video"
              ? mediaNoteT("library.import.videoFilter")
              : mediaNoteT("library.import.audioFilter"),
          extensions:
            entry.kind === "video"
              ? ["mp4", "mov", "m4v", "mkv", "webm", "avi"]
              : ["mp3", "m4a", "wav", "ogg", "flac", "aac", "opus"],
        },
      ],
    });
    const filePath = Array.isArray(picked) ? picked[0] : picked;
    if (!filePath || typeof filePath !== "string") return;
    try {
      await mutations.relinkLocal({ kind: entry.kind, id: entry.id }, filePath);
      toast.success(mediaNoteT("library.info.relinked"));
    } catch {
      toast.error(mediaNoteT("library.info.relinkFailed"));
    }
  };

  const draftEntry: MediaNoteEntry = { ...entry, tags };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={mediaNoteT("library.info.title")}
      width={540}
      footer={
        <div className="flex items-center justify-between gap-2">
          <div>
            {onRequestDelete && (
              <Button
                variant="ghost"
                size="sm"
                className="text-danger hover:bg-danger-soft"
                onClick={() => {
                  onOpenChange(false);
                  onRequestDelete(entry);
                }}
              >
                {mediaNoteT("library.delete.menu")}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              {mediaNoteT("library.cancel")}
            </Button>
            <Button variant="primary" size="sm" loading={saving} onClick={() => void handleSave()}>
              {mediaNoteT("library.info.save")}
            </Button>
          </div>
        </div>
      }
    >
      <DialogBody className="space-y-3.5 text-xs">
        <label className="block space-y-1">
          <span className="text-ink-2 font-medium">{mediaNoteT("library.info.name")}</span>
          <Input size="sm" value={title} onChange={e => setTitle(e.target.value)} />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-ink-2 font-medium">{mediaNoteT("library.info.author")}</span>
            <Input
              size="sm"
              value={author}
              onChange={e => setAuthor(e.target.value)}
              placeholder={mediaNoteT("library.info.authorPlaceholder")}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-ink-2 font-medium">{mediaNoteT("library.info.series")}</span>
            <Input
              size="sm"
              value={venue}
              onChange={e => setVenue(e.target.value)}
              placeholder={mediaNoteT("library.info.seriesPlaceholder")}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <span className="text-ink-2 block font-medium">
              {mediaNoteT("library.info.watchStatus")}
            </span>
            <Select<MediaWatchStatus>
              size="sm"
              aria-label={mediaNoteT("library.info.statusAria")}
              value={status}
              options={STATUSES.map(st => ({
                value: st,
                label: watchStatusLabel(st, entry.kind),
              }))}
              onValueChange={setStatus}
            />
          </div>
          <div className="space-y-1">
            <span className="text-ink-2 block font-medium">{mediaNoteT("library.tags.label")}</span>
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {tags.map(tag => (
                <span
                  key={tag}
                  className="bg-hover text-ink-1 rounded-tau-xs inline-flex items-center gap-1 px-2 py-0.5 text-[11px]"
                >
                  {tag}
                  <button
                    type="button"
                    aria-label={mediaNoteT("library.tags.removeAria", { value1: tag })}
                    className="text-ink-3 hover:text-ink-1 cursor-pointer"
                    onClick={() => setTags(prev => prev.filter(t => t !== tag))}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              <MediaTagPicker
                entries={[draftEntry]}
                tree={tree}
                onToggle={(tag, add) =>
                  setTags(prev =>
                    add
                      ? normalizeTags([...prev, tag], { hierarchical: true })
                      : prev.filter(t => t !== tag)
                  )
                }
                trigger={
                  <button
                    type="button"
                    className="border-line-1 text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-xs inline-flex h-6 cursor-pointer items-center gap-1 border px-2 text-[11px]"
                  >
                    <Plus className="size-3" />
                    {mediaNoteT("library.add.action")}
                  </button>
                }
              />
            </div>
          </div>
        </div>

        <label className="block space-y-1">
          <span className="text-ink-2 font-medium">{mediaNoteT("library.info.memo")}</span>
          <Textarea
            rows={2}
            value={memo}
            onChange={e => setMemo(e.target.value)}
            placeholder={mediaNoteT("library.info.memoPlaceholder")}
          />
        </label>

        {/* 只读事实区：使用 bg-surface + line-1 轻描边，避免偏深底色发闷 */}
        <div className="border-line-1 bg-surface rounded-tau-md grid grid-cols-2 gap-x-4 gap-y-2.5 border px-3.5 py-2.5">
          <div>
            <div className="text-ink-3 text-[11px]">{mediaNoteT("library.info.source")}</div>
            <div className="text-ink-1 mt-0.5 font-medium">
              {entry.kind === "video"
                ? mediaNoteT("library.kind.video")
                : mediaNoteT("library.kind.audio")}{" "}
              · {mediaSourceLabel(entry)}
            </div>
          </div>
          <div>
            <div className="text-ink-3 text-[11px]">
              {mediaNoteT("library.info.durationProgress")}
            </div>
            <div className="text-ink-1 mt-0.5 font-medium tabular-nums">
              {formatMediaDuration(entry.durationMs)}
              {mediaNoteT("library.info.played")}
              {formatMediaDuration(entry.lastPositionMs)}）
            </div>
          </div>
          <div>
            <div className="text-ink-3 text-[11px]">{mediaNoteT("library.info.transcript")}</div>
            <div className="text-ink-1 mt-0.5 font-medium">
              {entry.transcriptStatus === "ready"
                ? mediaNoteT("library.info.transcriptReady")
                : mediaNoteT("library.info.noTranscript")}
            </div>
          </div>
          <div>
            <div className="text-ink-3 text-[11px]">{mediaNoteT("library.info.notesProjects")}</div>
            <div className="text-ink-1 mt-0.5 font-medium">
              {entry.noteCount} {mediaNoteT("library.info.notesCount")}
              {entry.linkedProjects.length} {mediaNoteT("library.info.projectsCount")}
            </div>
          </div>
        </div>

        {entry.linkedProjects.length > 0 && (
          <div className="space-y-1">
            <div className="text-ink-2 font-medium">{mediaNoteT("library.link.projects")}</div>
            <div className="flex flex-wrap gap-1.5">
              {entry.linkedProjects.map(p => (
                <span
                  key={p.id}
                  className="bg-info-soft text-info rounded-tau-xs px-2 py-0.5 text-[11px] font-medium"
                >
                  {p.title}
                </span>
              ))}
            </div>
          </div>
        )}

        {entry.sourceMissing && entry.sourceKind === "local" && (
          <div className="border-danger/30 bg-danger-soft rounded-tau-md flex items-center justify-between gap-3 border px-3 py-2">
            <div className="min-w-0">
              <div className="text-danger flex items-center gap-1.5 font-medium">
                <AlertTriangle className="size-3.5 shrink-0" />
                {mediaNoteT("library.info.sourceMissing")}
              </div>
              <div className="text-ink-2 mt-0.5 truncate text-[11px]" title={entry.sourcePath}>
                {entry.sourcePath}
              </div>
            </div>
            <Button size="sm" variant="primary" onClick={() => void handleRelink()}>
              <FolderOpen className="size-3.5" />
              {mediaNoteT("library.info.relink")}
            </Button>
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}

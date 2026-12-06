import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import {
  Archive,
  ArchiveRestore,
  Check,
  Clock,
  FolderKanban,
  Minus,
  Sparkles,
  Tag,
  Trash2,
} from "lucide-react";
import { Button, Menu } from "@tau/ui";
import type { MediaNoteEntry, MediaWatchStatus } from "@/types/media-note";
import type { MediaTagNode } from "../model";
import { MediaTagPicker } from "./MediaTagPicker";

export function MediaBatchBar({
  selectedEntries,
  totalVisible,
  tree,
  onClear,
  onSelectAll,
  onToggleTag,
  onChangeStatus,
  onTranscribe,
  onLinkProject,
  onDelete,
}: {
  selectedEntries: MediaNoteEntry[];
  totalVisible: number;
  tree: MediaTagNode[];
  onClear: () => void;
  onSelectAll: () => void;
  onToggleTag: (tag: string, add: boolean) => void;
  onChangeStatus: (status: MediaWatchStatus | "unarchive") => void;
  onTranscribe?: () => void;
  onLinkProject: () => void;
  onDelete: () => void;
}) {
  const { t } = useMediaNoteI18n();
  const allArchived = selectedEntries.every(e => e.watchStatus === "archived");
  const untranscribedCount = selectedEntries.filter(e => e.transcriptStatus !== "ready").length;

  return (
    <div className="bg-accent-soft border-accent/25 rounded-tau-md flex w-full flex-wrap items-center justify-between gap-2 border px-3 py-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onClear}
          title={mediaNoteT("library.selection.cancel")}
          className="bg-accent text-inverse grid size-4 cursor-pointer place-items-center rounded-[4px]"
        >
          <Minus className="size-3" />
        </button>
        <span className="text-accent-text text-xs font-semibold tabular-nums">
          {mediaNoteT("library.selection.selected")}
          {selectedEntries.length} {mediaNoteT("library.selection.items")}
        </span>
        <Button variant="ghost" size="sm" onClick={onSelectAll}>
          {mediaNoteT("library.selection.all")}
          {totalVisible})
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <MediaTagPicker
          entries={selectedEntries}
          tree={tree}
          onToggle={onToggleTag}
          trigger={
            <Button size="sm">
              <Tag className="size-3.5" />
              {mediaNoteT("library.tags.edit")}
            </Button>
          }
        />

        <Menu
          align="end"
          trigger={
            <Button size="sm">
              <Clock className="size-3.5" />
              {mediaNoteT("library.status.edit")}
            </Button>
          }
        >
          <Menu.Item icon={<Check className="size-3.5" />} onSelect={() => onChangeStatus("done")}>
            {mediaNoteT("library.status.markDone")}
          </Menu.Item>
          <Menu.Item
            icon={<Clock className="size-3.5" />}
            onSelect={() => onChangeStatus("watching")}
          >
            {mediaNoteT("library.status.markWatching")}
          </Menu.Item>
          <Menu.Item onSelect={() => onChangeStatus("unwatched")}>
            {mediaNoteT("library.status.reset")}
          </Menu.Item>
          <Menu.Separator />
          <Menu.Item
            icon={
              allArchived ? (
                <ArchiveRestore className="size-3.5" />
              ) : (
                <Archive className="size-3.5" />
              )
            }
            onSelect={() => onChangeStatus(allArchived ? "unarchive" : "archived")}
          >
            {allArchived
              ? mediaNoteT("library.status.unarchive")
              : mediaNoteT("library.status.archived")}
          </Menu.Item>
        </Menu>

        {onTranscribe && (
          <Button size="sm" disabled={untranscribedCount === 0} onClick={onTranscribe}>
            <Sparkles className="size-3.5" />
            {t("library.transcribe.batchBtn")}
            {untranscribedCount > 0 ? ` (${untranscribedCount})` : ""}
          </Button>
        )}

        <Button size="sm" onClick={onLinkProject}>
          <FolderKanban className="size-3.5" />
          {mediaNoteT("library.link.action")}
        </Button>

        <Button
          size="sm"
          variant="ghost"
          className="text-danger hover:bg-danger-soft"
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" />
          {mediaNoteT("library.delete.action")}
        </Button>
      </div>
    </div>
  );
}

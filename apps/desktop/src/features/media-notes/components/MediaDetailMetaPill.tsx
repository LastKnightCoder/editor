import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useRef, useState } from "react";
import { Archive, ArchiveRestore, Check, ChevronDown, FolderKanban, Info, Tag } from "lucide-react";
import { Popover, cn, toast } from "@tau/ui";
import { openPage } from "@/services/page-navigation";
import type { MediaNoteKind, MediaWatchStatus } from "@/types/media-note";
import { useMediaNoteEntry } from "@/components/MediaNote/libraryQueries";
import { watchStatusLabel } from "../model";
import { useMediaNoteMutations, useMediaNoteTagTree } from "../queries";
import { MediaInfoDialog } from "./MediaInfoDialog";
import { MediaTagPicker } from "./MediaTagPicker";

const QUICK_STATUSES: Array<Exclude<MediaWatchStatus, "archived">> = [
  "done",
  "watching",
  "unwatched",
];

const DOT_CLASS: Record<MediaWatchStatus, string> = {
  unwatched: "bg-ink-3",
  watching: "bg-warn",
  done: "bg-ok",
  archived: "bg-info",
};

export function MediaDetailMetaPill({ kind, id }: { kind: MediaNoteKind; id: number }) {
  useMediaNoteI18n();
  const { data: entry } = useMediaNoteEntry({ kind, id });
  const { tree } = useMediaNoteTagTree();
  const mutations = useMediaNoteMutations();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  if (!entry) return null;

  const archived = entry.watchStatus === "archived";

  const changeStatus = async (next: MediaWatchStatus | "unarchive") => {
    setMenuOpen(false);
    const prev = entry.watchStatus;
    try {
      await mutations.batchUpdate({
        refs: [{ kind, id }],
        watchStatus: next,
      });
      const msg =
        next === "unarchive"
          ? mediaNoteT("library.status.unarchived")
          : mediaNoteT("library.status.changed", { value1: watchStatusLabel(next, kind) });
      toast.success(msg, {
        action: {
          label: mediaNoteT("library.undo"),
          onClick: () => {
            void mutations.patchMeta({ kind, id }, { watchStatus: prev });
          },
        },
      });
    } catch {
      toast.error(mediaNoteT("library.status.failed"));
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      {entry.linkedProjects.slice(0, 2).map(proj => (
        <button
          key={proj.id}
          type="button"
          onClick={() => void openPage("project-detail", { id: proj.id, itemId: proj.itemId })}
          title={mediaNoteT("library.link.projectTitle", { value1: proj.title })}
          className="border-line-1 bg-surface text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm hidden h-7 max-w-[140px] cursor-pointer items-center gap-1 border px-2 text-xs transition-colors sm:inline-flex"
        >
          <FolderKanban className="size-3.5 shrink-0" />
          <span className="truncate">{proj.title}</span>
        </button>
      ))}

      <Popover
        open={menuOpen}
        onOpenChange={setMenuOpen}
        placement="bottom-end"
        arrow={false}
        className="w-[184px]"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            className="border-line-1 bg-surface text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm inline-flex h-7 cursor-pointer items-center gap-1.5 border px-2.5 text-xs transition-colors"
          >
            <span className={cn("size-1.5 rounded-full", DOT_CLASS[entry.watchStatus])} />
            <span>{watchStatusLabel(entry.watchStatus, kind)}</span>
            {entry.tags.length > 0 && (
              <span className="text-ink-3">
                · {entry.tags.length} {mediaNoteT("library.tags.label")}
              </span>
            )}
            <ChevronDown className="text-ink-3 size-3" />
          </button>
        }
      >
        <div className="p-1.5">
          {QUICK_STATUSES.map(st => (
            <button
              key={st}
              type="button"
              onClick={() => void changeStatus(st)}
              className="hover:bg-hover rounded-tau-sm flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs"
            >
              <span className={cn("size-1.5 rounded-full", DOT_CLASS[st])} />
              <span className="flex-1">{watchStatusLabel(st, kind)}</span>
              {entry.watchStatus === st && <Check className="text-accent-text size-3.5" />}
            </button>
          ))}
          <div className="bg-line-1 my-1 h-px" />
          <button
            type="button"
            onClick={() => void changeStatus(archived ? "unarchive" : "archived")}
            className="hover:bg-hover rounded-tau-sm flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs"
          >
            {archived ? (
              <>
                <ArchiveRestore className="text-ink-2 size-3.5" />
                <span>{mediaNoteT("library.status.unarchive")}</span>
              </>
            ) : (
              <>
                <Archive className="text-ink-2 size-3.5" />
                <span>{mediaNoteT("library.status.archived")}</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setTagsOpen(true);
            }}
            className="hover:bg-hover rounded-tau-sm flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs"
          >
            <Tag className="text-ink-2 size-3.5" />
            <span>{mediaNoteT("library.tags.manage")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setInfoOpen(true);
            }}
            className="hover:bg-hover rounded-tau-sm flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs"
          >
            <Info className="text-ink-2 size-3.5" />
            <span>{mediaNoteT("library.info.open")}</span>
          </button>
        </div>
      </Popover>

      <MediaTagPicker
        anchor={triggerRef.current}
        open={tagsOpen}
        onOpenChange={setTagsOpen}
        placement="bottom-end"
        entries={[entry]}
        tree={tree}
        onToggle={(tag, add) => {
          void mutations.batchUpdate({
            refs: [{ kind, id }],
            ...(add ? { addTags: [tag] } : { removeTags: [tag] }),
          });
        }}
      />

      <MediaInfoDialog entry={entry} open={infoOpen} tree={tree} onOpenChange={setInfoOpen} />
    </div>
  );
}

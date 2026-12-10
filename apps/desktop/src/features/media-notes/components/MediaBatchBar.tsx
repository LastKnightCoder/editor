/**
 * 音视频多选工具条：基于共享 BatchDeleteBar 统一收展外壳与计数/全选/删除/完成布局，
 * 中段保留音视频专属批量动作（改标签 · 改状态 · 批量转写 · 加入项目）。
 */

import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  Clock,
  FolderKanban,
  Sparkles,
  Tag,
} from "lucide-react";
import { Button, Menu } from "@tau/ui";
import { BatchDeleteBar } from "@/features/shared/list/BatchControls";
import { useListI18n } from "@/features/shared/list/i18n";
import type { MediaNoteEntry, MediaWatchStatus } from "@/types/media-note";
import type { MediaTagNode } from "../model";
import { MediaTagPicker } from "./MediaTagPicker";

export function MediaBatchBar({
  open,
  selectedEntries,
  totalVisible,
  allSelected,
  tree,
  onClear,
  onSelectAll,
  onToggleTag,
  onChangeStatus,
  onTranscribe,
  onLinkProject,
  onDelete,
  className,
}: {
  open: boolean;
  selectedEntries: MediaNoteEntry[];
  totalVisible: number;
  allSelected: boolean;
  tree: MediaTagNode[];
  onClear: () => void;
  onSelectAll: () => void;
  onToggleTag: (tag: string, add: boolean) => void;
  onChangeStatus: (status: MediaWatchStatus | "unarchive") => void;
  onTranscribe?: () => void;
  onLinkProject: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const { t } = useMediaNoteI18n();
  const { t: tList } = useListI18n();
  const count = selectedEntries.length;
  const disabled = count === 0;
  const allArchived = count > 0 && selectedEntries.every(e => e.watchStatus === "archived");
  const untranscribedCount = selectedEntries.filter(e => e.transcriptStatus !== "ready").length;

  return (
    <BatchDeleteBar
      open={open}
      count={count}
      selectedLabel={mediaNoteT("library.selection.count", { count })}
      allSelected={allSelected}
      selectAllLabel={tList("batch.selectAll", { count: totalVisible })}
      selectAllDisabled={totalVisible === 0}
      onToggleAll={onSelectAll}
      onDelete={onDelete}
      onExit={onClear}
      className={className}
      actions={
        <>
          {disabled ? (
            <Button variant="ghost" size="sm" icon={Tag} disabled>
              {mediaNoteT("library.tags.edit")}
            </Button>
          ) : (
            <MediaTagPicker
              entries={selectedEntries}
              tree={tree}
              onToggle={onToggleTag}
              trigger={
                <Button variant="ghost" size="sm" icon={Tag}>
                  {mediaNoteT("library.tags.edit")}
                </Button>
              }
            />
          )}

          {disabled ? (
            <Button variant="ghost" size="sm" icon={Clock} disabled>
              {mediaNoteT("library.status.edit")}
              <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
            </Button>
          ) : (
            <Menu
              align="start"
              trigger={
                <Button variant="ghost" size="sm" icon={Clock}>
                  {mediaNoteT("library.status.edit")}
                  <ChevronDown className="text-ink-3 size-3.5" strokeWidth={1.75} />
                </Button>
              }
            >
              <Menu.Item
                icon={<Check className="size-3.5" />}
                onSelect={() => onChangeStatus("done")}
              >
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
          )}

          {onTranscribe && (
            <Button
              variant="ghost"
              size="sm"
              icon={Sparkles}
              disabled={disabled || untranscribedCount === 0}
              onClick={onTranscribe}
            >
              {t("library.transcribe.batchBtn")}
              {untranscribedCount > 0 ? ` (${untranscribedCount})` : ""}
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            icon={FolderKanban}
            disabled={disabled}
            onClick={onLinkProject}
          >
            {mediaNoteT("library.link.action")}
          </Button>
        </>
      }
    />
  );
}

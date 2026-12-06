import { mediaNoteT } from "@/components/MediaNote/binding";
import type { MediaNoteEntry, MediaNoteKind, MediaWatchStatus } from "@/types/media-note";
import { normalizeTags } from "@/utils/tags";

export type MediaKindFilter = "all" | MediaNoteKind;
export type MediaStatusFilter = "all" | MediaWatchStatus;
export type MediaSortBy = "recent" | "notes" | "duration" | "title";
export type MediaViewMode = "grid" | "list";

export interface MediaFilterState {
  tag: string;
  kind: MediaKindFilter;
  status: MediaStatusFilter;
  onlyNoNotes: boolean;
  query: string;
  sort: MediaSortBy;
}

export interface MediaTagNode {
  name: string;
  path: string;
  count: number;
  children: MediaTagNode[];
}

export const DEFAULT_MEDIA_FILTER: MediaFilterState = {
  tag: "",
  kind: "all",
  status: "all",
  onlyNoNotes: false,
  query: "",
  sort: "recent",
};

export function watchStatusLabel(status: MediaWatchStatus, kind: MediaNoteKind = "video"): string {
  const isAudio = kind === "audio";
  switch (status) {
    case "unwatched":
      return isAudio
        ? mediaNoteT("library.status.audioUnwatched")
        : mediaNoteT("library.status.videoUnwatched");
    case "watching":
      return isAudio
        ? mediaNoteT("library.status.audioWatching")
        : mediaNoteT("library.status.videoWatching");
    case "done":
      return isAudio
        ? mediaNoteT("library.status.audioDone")
        : mediaNoteT("library.status.videoDone");
    case "archived":
      return mediaNoteT("library.status.archived");
  }
}

export function formatMediaDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function mediaProgressRatio(
  entry: Pick<MediaNoteEntry, "lastPositionMs" | "durationMs">
): number {
  if (!entry.durationMs || entry.durationMs <= 0) return 0;
  return Math.max(0, Math.min(1, entry.lastPositionMs / entry.durationMs));
}

export function matchesTagPrefix(tags: readonly string[], prefix: string): boolean {
  if (!prefix) return true;
  return tags.some(tag => tag === prefix || tag.startsWith(`${prefix}/`));
}

/** 按路径段构造层级标签树（仅统计未归档条目，父节点计数去重聚合所有子节点） */
export function buildMediaTagTree(
  items: readonly MediaNoteEntry[],
  draftTags: readonly string[] = []
): MediaTagNode[] {
  interface MutableNode {
    name: string;
    path: string;
    count: number;
    children: Map<string, MutableNode>;
  }
  const root = new Map<string, MutableNode>();

  const ensurePath = (rawPath: string, increment: boolean, seen?: Set<string>) => {
    const parts = rawPath.split("/").filter(Boolean);
    let cur = root;
    let acc = "";
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = cur.get(seg);
      if (!node) {
        node = { name: seg, path: acc, count: 0, children: new Map() };
        cur.set(seg, node);
      }
      if (increment && (!seen || !seen.has(acc))) {
        node.count += 1;
        seen?.add(acc);
      }
      cur = node.children;
    }
  };

  for (const item of items) {
    if (item.watchStatus === "archived") continue;
    const seen = new Set<string>();
    for (const tag of item.tags) {
      ensurePath(tag, true, seen);
    }
  }

  for (const draft of normalizeTags(draftTags, { hierarchical: true })) {
    ensurePath(draft, false);
  }

  const freeze = (map: Map<string, MutableNode>): MediaTagNode[] =>
    Array.from(map.values())
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      .map(node => ({
        name: node.name,
        path: node.path,
        count: node.count,
        children: freeze(node.children),
      }));

  return freeze(root);
}

export function collectAllMediaTags(
  items: readonly MediaNoteEntry[],
  draftTags: readonly string[] = []
): string[] {
  const all = new Set<string>(normalizeTags(draftTags, { hierarchical: true }));
  for (const item of items) {
    for (const tag of item.tags) all.add(tag);
  }
  return Array.from(all).sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function countMediaStatuses(
  items: readonly MediaNoteEntry[]
): Record<MediaStatusFilter, number> {
  const counts: Record<MediaStatusFilter, number> = {
    all: 0,
    unwatched: 0,
    watching: 0,
    done: 0,
    archived: 0,
  };
  for (const item of items) {
    counts[item.watchStatus] += 1;
    if (item.watchStatus !== "archived") counts.all += 1;
  }
  return counts;
}

export function filterAndSortMediaNotes(
  items: readonly MediaNoteEntry[],
  filter: MediaFilterState
): MediaNoteEntry[] {
  const q = filter.query.trim().toLowerCase();
  const filtered = items.filter(item => {
    if (filter.status === "all") {
      if (item.watchStatus === "archived") return false;
    } else if (item.watchStatus !== filter.status) {
      return false;
    }
    if (filter.kind !== "all" && item.kind !== filter.kind) return false;
    if (filter.onlyNoNotes && item.noteCount > 0) return false;
    if (filter.tag && !matchesTagPrefix(item.tags, filter.tag)) return false;
    if (q) {
      const hay = [
        item.title,
        item.author,
        item.venue,
        item.memo,
        mediaSourceLabel(item),
        item.tags.join(" "),
        item.linkedProjects.map(p => p.title).join(" "),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    switch (filter.sort) {
      case "notes":
        return (
          b.noteCount - a.noteCount ||
          (b.lastOpenTime ?? b.updateTime) - (a.lastOpenTime ?? a.updateTime)
        );
      case "duration":
        return (b.durationMs ?? 0) - (a.durationMs ?? 0);
      case "title":
        return a.title.localeCompare(b.title, "zh-CN");
      case "recent":
      default:
        return (b.lastOpenTime ?? b.updateTime) - (a.lastOpenTime ?? a.updateTime);
    }
  });
  return filtered;
}

export function pickContinueItems(items: readonly MediaNoteEntry[], limit = 3): MediaNoteEntry[] {
  return items
    .filter(item => item.watchStatus === "watching" && !item.sourceMissing)
    .sort((a, b) => (b.lastOpenTime ?? b.updateTime) - (a.lastOpenTime ?? a.updateTime))
    .slice(0, limit);
}

export function mediaSourceLabel(
  entry: Pick<MediaNoteEntry, "sourceKind" | "sourcePath" | "sourceLabel">
): string {
  if (entry.sourceKind === "plugin") return entry.sourceLabel;
  if (entry.sourceKind === "recording") return mediaNoteT("library.source.recording");
  if (entry.sourceKind === "remote") return mediaNoteT("library.source.remote");
  const extension = entry.sourcePath.split(/[\\/]/).pop()?.split(".").pop()?.toUpperCase();
  return extension
    ? mediaNoteT("library.source.localFormat", { format: extension })
    : mediaNoteT("library.source.local");
}

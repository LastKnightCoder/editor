/**
 * 视频引用的定位：页面上已挂着同一来源的播放器时就地跳转（保持播放 / 暂停），
 * 否则交给宿主打开预览（右栏视频视图）。播放器由视频页、白板视频笔记面板与右栏预览登记。
 */

import { videoSourceKey, type VideoOrigin, type VideoSourceRef } from "@/types/video-source";

export interface VideoPlayerHandle {
  seekTo(time: number, from?: VideoLocateFrom): void;
  kind?: "page" | "preview";
  selectNote?(noteId: number): void;
  /** 所在视图当前可见（Activity 隐藏或被盖住的页面不接管定位） */
  isVisible(): boolean;
}

export interface VideoLocateFrom {
  /** 打开预览的文档正文，用于「本文中的这段视频」 */
  contentId?: number;
  /** 打开它的节点，关闭预览后焦点回到这里 */
  element?: HTMLElement | null;
  /** 是否由键盘打开（焦点进入预览） */
  keyboard?: boolean;
  origin?: VideoOrigin;
  restoreFocus?(): void;
}

type Preview = (
  source: VideoSourceRef,
  time: number,
  from: VideoLocateFrom
) => void | Promise<void>;

const players = new Map<string, Set<VideoPlayerHandle>>();
let preview: Preview | null = null;

/** 「在视频页打开」后待执行的定位：视频页的播放器登记时取走 */
let pendingSeek: { key: string; time?: number; noteId?: number } | null = null;
let pendingNote: { elementId: string; at: number } | null = null;
const noteOpenListeners = new Set<() => void>();

export function requestVideoNoteOpen(elementId: string) {
  pendingNote = { elementId, at: Date.now() };
  noteOpenListeners.forEach(listener => listener());
}
export function takeVideoNoteOpen(matches: (elementId: string) => boolean) {
  if (!pendingNote || Date.now() - pendingNote.at > 30_000) {
    pendingNote = null;
    return undefined;
  }
  if (!matches(pendingNote.elementId)) return undefined;
  const id = pendingNote.elementId;
  pendingNote = null;
  return id;
}
export function subscribeVideoNoteOpen(listener: () => void) {
  noteOpenListeners.add(listener);
  return () => {
    noteOpenListeners.delete(listener);
  };
}

export function requestSeekOnOpen(source: VideoSourceRef, time?: number, noteId?: number) {
  for (const player of players.get(videoSourceKey(source)) ?? []) {
    if (player.kind !== "preview" && player.isVisible()) {
      pendingSeek = null;
      if (noteId !== undefined) player.selectNote?.(noteId);
      if (time !== undefined) player.seekTo(time);
      return;
    }
  }
  pendingSeek = { key: videoSourceKey(source), time, noteId };
}

export function registerVideoPlayer(source: VideoSourceRef, player: VideoPlayerHandle) {
  const key = videoSourceKey(source);
  const set = players.get(key) ?? new Set();
  set.add(player);
  players.set(key, set);
  if (pendingSeek?.key === key && player.kind !== "preview") {
    const { time, noteId } = pendingSeek;
    pendingSeek = null;
    if (noteId !== undefined) player.selectNote?.(noteId);
    if (time !== undefined) player.seekTo(time);
  }
  return () => {
    set.delete(player);
    if (!set.size) players.delete(key);
  };
}

/** 正文里渲染出来的视频引用，按正文登记：右栏列出「本文中的这段视频」并滚动到所选一条 */
export interface VideoRefMount {
  sourceKey: string;
  time: number;
  element: HTMLElement;
}

const mounts = new Map<number, Set<VideoRefMount>>();
const mountListeners = new Set<() => void>();
let mountVersion = 0;

export function registerVideoRefMount(contentId: number, mount: VideoRefMount) {
  const set = mounts.get(contentId) ?? new Set();
  set.add(mount);
  mounts.set(contentId, set);
  mountVersion++;
  mountListeners.forEach(listener => listener());
  return () => {
    set.delete(mount);
    if (!set.size) mounts.delete(contentId);
    mountVersion++;
    mountListeners.forEach(listener => listener());
  };
}

export const subscribeVideoRefMounts = (listener: () => void) => {
  mountListeners.add(listener);
  return () => mountListeners.delete(listener);
};
export const videoRefMountVersion = () => mountVersion;

/** 一篇正文里引用同一来源的位置，按文档顺序 */
export function videoRefMountsOf(contentId: number, source: VideoSourceRef) {
  const key = videoSourceKey(source);
  return [...(mounts.get(contentId) ?? [])]
    .filter(mount => mount.sourceKey === key && mount.element.isConnected)
    .sort((a, b) =>
      a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    );
}

export function setVideoPreviewHandler(handler: Preview | null) {
  preview = handler;
}

export function findVisibleVideoPlayer(source: VideoSourceRef) {
  let preview: VideoPlayerHandle | undefined;
  for (const player of players.get(videoSourceKey(source)) ?? []) {
    if (!player.isVisible()) continue;
    if (player.kind !== "preview") return player;
    preview ??= player;
  }
  return preview;
}

export function locateVideo(source: VideoSourceRef, time: number, from: VideoLocateFrom = {}) {
  if (!Number.isFinite(time)) return;
  time = Math.max(0, time);
  const player = findVisibleVideoPlayer(source);
  if (player) return player.seekTo(time, from);
  // 音频笔记只在自己的页面上定位；右栏预览与「在页面打开」尚未支持音频
  if (source.kind === "audio-note") return;
  const opened = preview
    ? preview(source, time, from)
    : import("./openVideoPage").then(({ openVideoPage }) =>
        openVideoPage(source, time, from.contentId)
      );
  void Promise.resolve(opened).catch(error => console.error("[video-ref] 打开视频失败", error));
}

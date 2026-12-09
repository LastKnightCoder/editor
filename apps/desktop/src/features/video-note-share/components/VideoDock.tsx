/**
 * 右栏视频预览：普通文档里点时间戳或截图来源行时打开，定位到该时刻、默认暂停。
 * 来源不可用时在画面位置说明真实原因并给恢复动作；「本文中的这段视频」列出本文对同一视频的全部引用。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArchiveX,
  ArrowUpRight,
  ChevronLeft,
  CircleAlert,
  FileQuestion,
  HardDriveDownload,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Puzzle,
  WifiOff,
  X,
} from "lucide-react";
import { VideoPlayer, type VideoMarker } from "@tau/shared";
import { Button, IconButton, cn, toast } from "@tau/ui";
import type { AssistViewProps } from "@/app/assistViews";
import { useShellStore } from "@/app/shellStore";
import LocalVideo from "@/components/LocalVideo";
import { selectFile } from "@/commands/file";
import { relinkLocalVideoSource } from "@/commands/video-source";
import {
  registerVideoPlayer,
  subscribeVideoRefMounts,
  videoRefMountVersion,
  videoRefMountsOf,
} from "@/editor-extensions/video-ref/locator";
import { openVideoPage } from "@/editor-extensions/video-ref/openVideoPage";
import {
  invalidateVideoSources,
  useVideoSourceStatus,
} from "@/editor-extensions/video-ref/queries";
import { formatTimestamp } from "@/editor-extensions/video-ref/types";
import { useVideoProviderName } from "@/hooks/useVideoProviders";
import { useOverlayDismiss } from "@/page/PageProvider";
import { useMediaPageShortcuts } from "@/features/shortcuts/useMediaPageShortcuts";
import { openPage } from "@/services/page-navigation";
import { isOnlineVideoType } from "@/types/online-video";
import { isLocalVideoMeta, isRemoteVideoMeta } from "@/types";
import { videoSourceKey } from "@/types/video-source";
import { useVideoNoteShareI18n } from "../i18n";
import { usePreviewSource } from "../usePreviewSource";
import { discardVideoDockFocus, openVideoDock, type VideoDockParams } from "../videoDock";
import { VideoUnavailable, type UnavailableAction } from "./VideoUnavailable";

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

export function VideoDock({ open, onClose, back, entry, update }: AssistViewProps) {
  const { t } = useVideoNoteShareI18n();
  const params = entry.params as VideoDockParams;
  const { source, time, contentId, keyboard } = params;
  const expanded = useShellStore(s => s.assistExpanded);
  const setExpanded = useShellStore(s => s.setAssistExpanded);
  useOverlayDismiss(() => setExpanded(false), open && expanded);

  const resolved = useVideoSourceStatus(source);
  const status = resolved.status?.state === "available" ? resolved.status : undefined;
  const meta = status?.metaInfo ?? null;
  const providerId = meta && isOnlineVideoType(meta.type) ? meta.type : undefined;
  const providerName = useVideoProviderName(providerId) ?? providerId ?? "";
  const playable =
    !!status && resolved.problem !== "local-missing" && resolved.problem !== "plugin-missing";
  const preview = usePreviewSource(meta, playable);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  const title = status?.title || t("dock.label");
  const updateEntry = useRef(update);
  updateEntry.current = update;
  useEffect(() => {
    if (status) updateEntry.current({ label: status.title });
  }, [status]);

  // 播放器：定位到请求的时刻并暂停；作为同源播放器登记，再点本视频的其他引用就地跳转
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
  const setVideo = useCallback((element: HTMLVideoElement | null) => {
    videoRef.current = element;
    setVideoElement(element);
  }, []);
  const [seek, setSeek] = useState({ time, revision: 0 });
  const activeTime = seek.time;
  const seekTo = useCallback(
    (time: number) => setSeek(current => ({ time, revision: current.revision + 1 })),
    []
  );
  useEffect(() => seekTo(time), [time, source, entry.revision, seekTo]);
  useEffect(() => {
    const video = videoElement;
    if (!video) return;
    const applySeek = () => {
      video.currentTime = seek.time;
    };
    if (video.readyState >= 1) applySeek();
    else video.addEventListener("loadedmetadata", applySeek, { once: true });
    return () => video.removeEventListener("loadedmetadata", applySeek);
  }, [videoElement, seek]);
  useEffect(() => {
    if (keyboard && videoElement) videoElement.closest<HTMLElement>('[tabindex="0"]')?.focus();
  }, [keyboard, videoElement, entry.revision]);
  useMediaPageShortcuts({
    getMedia: () => videoRef.current,
    singleKey: false,
    enabled: open,
  });
  useEffect(
    () =>
      registerVideoPlayer(source, {
        kind: "preview",
        seekTo: (next, from) => {
          seekTo(next);
          if (from) void openVideoDock(source, next, from);
        },
        isVisible: () => open,
      }),
    [source, open, seekTo]
  );

  // 本文中的这段视频：按正文登记的渲染位置列出
  const mountVersion = useSyncExternalStore(subscribeVideoRefMounts, videoRefMountVersion);
  const refs = useMemo(
    () => (contentId ? videoRefMountsOf(contentId, source) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contentId, source, mountVersion]
  );
  const markers = useMemo<VideoMarker[]>(
    () =>
      refs.map((ref, index) => ({
        id: `${index}:${ref.time}`,
        time: ref.time,
        kind: "timestamp",
        content: formatTimestamp(ref.time),
      })),
    [refs]
  );
  const jumpTo = (index: number) => {
    const ref = refs[index];
    if (!ref) return;
    seekTo(ref.time);
    if (videoRef.current) videoRef.current.currentTime = ref.time;
    ref.element.scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const [busy, setBusy] = useState(false);
  const [mediaError, setMediaError] = useState<{ key: string; message: string } | null>(null);
  const [reload, setReload] = useState(0);
  const mediaKey = `${videoSourceKey(source)}:${preview.src}`;
  const retry = () => {
    setMediaError(null);
    setReload(current => current + 1);
    preview.retry?.();
    invalidateVideoSources();
    setOnline(navigator.onLine);
  };
  const relink = async () => {
    const picked = await selectFile({
      properties: ["openFile"],
      filters: [{ name: "Video", extensions: ["mp4", "mov", "avi", "mkv", "flv", "wmv", "webm"] }],
    });
    const filePath = picked?.[0];
    if (!filePath) return;
    setBusy(true);
    try {
      const { references } = await relinkLocalVideoSource(source, filePath);
      invalidateVideoSources();
      toast.success(references ? t("relinked", { count: references }) : t("relinkedNone"));
    } catch (error) {
      toast.error(
        t("relinkFailed", { error: error instanceof Error ? error.message : String(error) })
      );
    } finally {
      setBusy(false);
    }
  };

  const kindLabel = !meta
    ? ""
    : isLocalVideoMeta(meta)
      ? t("kind.local")
      : isRemoteVideoMeta(meta)
        ? t("kind.remote")
        : providerName;

  let stage: React.ReactNode;
  const unavailable = (
    icon: Parameters<typeof VideoUnavailable>[0]["icon"],
    heading: string,
    description?: string,
    actions?: UnavailableAction[],
    spinning?: boolean
  ) => (
    <VideoUnavailable
      icon={icon}
      title={heading}
      description={description}
      actions={actions}
      spinning={spinning}
    />
  );
  if (resolved.error)
    stage = unavailable(CircleAlert, t("state.failed.title"), resolved.error, [
      { label: t("state.retry"), onClick: retry },
    ]);
  else if (resolved.loading)
    stage = unavailable(LoaderCircle, t("state.loading"), undefined, [], true);
  else if (resolved.problem === "deleted") {
    const original = params.origin?.url;
    const url = original && /^https?:\/\//i.test(original) ? original : undefined;
    stage = unavailable(
      ArchiveX,
      t("state.deleted.title"),
      t("state.deleted.desc"),
      url
        ? [
            {
              label: t("state.deleted.origin"),
              onClick: () => window.open(url, "_blank", "noopener,noreferrer"),
            },
          ]
        : []
    );
  } else if (resolved.problem === "local-missing" && meta && isLocalVideoMeta(meta))
    stage = unavailable(
      FileQuestion,
      t("state.local.title", { file: fileName(meta.filePath) }),
      t("state.local.desc"),
      [{ label: t("state.local.relink"), onClick: () => void relink(), busy }]
    );
  else if (resolved.problem === "plugin-missing")
    stage = unavailable(
      Puzzle,
      t("state.plugin.title", { provider: providerName }),
      t("state.plugin.desc"),
      [{ label: t("state.plugin.action"), onClick: () => void openPage("plugins", {}) }]
    );
  else if (
    !online &&
    !preview.cached &&
    !preview.checking &&
    (providerId || (meta && isRemoteVideoMeta(meta)))
  ) {
    stage = unavailable(WifiOff, t("state.offline.title"), t("state.offline.desc"), [
      { label: t("state.retry"), onClick: retry },
    ]);
  } else if (preview.needsDownload)
    stage = unavailable(HardDriveDownload, t("state.download.title"), t("state.download.desc"), [
      { label: t("state.download.action"), onClick: () => preview.choose("download") },
      { label: t("state.download.stream"), onClick: () => preview.choose("stream") },
    ]);
  else if (preview.error || mediaError?.key === mediaKey)
    stage = unavailable(
      providerId ? Puzzle : CircleAlert,
      providerId
        ? t("state.pluginError.title", { provider: providerName })
        : t("state.failed.title"),
      preview.error ?? mediaError?.message,
      [
        { label: t("state.retry"), onClick: retry },
        ...(providerId
          ? [
              {
                label: t("state.pluginError.settings"),
                onClick: () =>
                  void openPage("plugin-detail", { pluginId: providerId, tab: "settings" }),
              },
            ]
          : []),
      ]
    );
  else if (preview.ready && preview.src != null) {
    const Player = preview.useLocalVideo ? LocalVideo : VideoPlayer;
    stage = (
      <Player
        key={`${mediaKey}:${reload}`}
        ref={setVideo}
        src={preview.src}
        crossOrigin="anonymous"
        className="w-full"
        markers={markers}
        onMarkerClick={marker => jumpTo(markers.indexOf(marker))}
        onError={() =>
          setMediaError({
            key: mediaKey,
            message: videoRef.current?.error?.message || t("state.failed.title"),
          })
        }
        {...(preview.useLocalVideo
          ? {
              onLoadError: (error: unknown) =>
                setMediaError({
                  key: mediaKey,
                  message: error instanceof Error ? error.message : t("state.failed.title"),
                }),
            }
          : {})}
      />
    );
  } else
    stage = (
      <div className="rounded-tau-md shadow-card relative aspect-video w-full">
        {preview.loader}
      </div>
    );

  const activeIndex = refs.findIndex(ref => Math.abs(ref.time - activeTime) < 0.5);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 flex-none items-center gap-0.5 pr-2 pl-2">
        {back && (
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            title={t("dock.back", { name: back.label })}
            onClick={back.go}
            className="mr-1 max-w-[9rem] flex-none px-2"
          >
            <span className="truncate">{back.label}</span>
          </Button>
        )}
        <div className="min-w-0 flex-1 px-1.5" title={title}>
          <div className="text-tau-sm text-ink-1 truncate font-medium">{title}</div>
          {kindLabel && (
            <div className="text-tau-tiny text-ink-3 truncate">
              {t("dock.from", { kind: kindLabel })}
            </div>
          )}
        </div>
        {status?.place && (
          <IconButton
            title={t("dock.openPage")}
            aria-label={t("dock.openPage")}
            className="size-7"
            onClick={() => {
              discardVideoDockFocus();
              useShellStore.getState().closeAssist();
              void openVideoPage(source, videoRef.current?.currentTime ?? activeTime, contentId);
            }}
          >
            <ArrowUpRight size={15} strokeWidth={1.75} />
          </IconButton>
        )}
        <IconButton
          title={expanded ? t("dock.collapse") : t("dock.expand")}
          aria-label={expanded ? t("dock.collapse") : t("dock.expand")}
          className="size-7"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <Minimize2 size={15} strokeWidth={1.75} />
          ) : (
            <Maximize2 size={15} strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton
          title={t("dock.close")}
          aria-label={t("dock.close")}
          className="size-7"
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.75} />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-4">
        {stage}
        {contentId !== undefined && (
          <section className="mt-5">
            <h3 className="text-tau-meta text-ink-3 mb-1.5 px-1 font-medium">{t("dock.refs")}</h3>
            {refs.length === 0 ? (
              <p className="text-tau-meta text-ink-3 px-1">{t("dock.refsEmpty")}</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {refs.map((ref, index) => (
                  <li key={`${index}:${ref.time}`}>
                    <button
                      type="button"
                      onClick={() => jumpTo(index)}
                      aria-current={index === activeIndex || undefined}
                      className={cn(
                        "text-tau-sm ease-tau-out flex w-full cursor-pointer items-baseline gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-[160ms]",
                        index === activeIndex
                          ? "bg-selected text-ink-1"
                          : "text-ink-2 hover:bg-hover hover:text-ink-1"
                      )}
                    >
                      <span className="text-accent-text shrink-0 font-medium tabular-nums">
                        {formatTimestamp(ref.time)}
                      </span>
                      <span className="line-clamp-2 min-w-0">{contextOf(ref.element)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

/** 引用所在段落的开头一句，作为列表里的上下文 */
function contextOf(element: HTMLElement) {
  const block = element.closest("[data-slate-node='element']:not([data-slate-inline])");
  const text = (block?.textContent ?? "").replace(/[\uFEFF\s]+/g, " ").trim();
  return text.slice(0, 80);
}

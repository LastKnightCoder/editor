import { useCallback, useEffect, useMemo } from "react";
import { useSlateSelector, useSlateStatic } from "slate-react";
import { useVideoProviderName } from "@/hooks/useVideoProviders";
import { useAudioProviderName } from "@/hooks/useAudioProviders";
import { isOnlineAudioType } from "@/types/online-audio";
import { isOnlineVideoType } from "@/types/online-video";
import { isVideoSourceRef, videoSourceKey, type VideoSourceRef } from "@/types/video-source";
import { useVideoRefHost } from "./context";
import { useVideoRefI18n } from "./i18n";
import { registerVideoRefMount } from "./locator";
import { useInferredVideoSource, useVideoSourceStatus } from "./queries";
import type { VideoRefElement } from "./types";
import { documentVideoSources } from "./documentSources";
import { restoreVideoRefSelection } from "./editorContext";

const DOT_COLORS = [
  "var(--tau-accent-text)",
  "var(--tau-tag-2)",
  "var(--tau-tag-3)",
  "var(--tau-tag-4)",
  "var(--tau-tag-5)",
  "var(--tau-tag-1)",
];

export function useVideoRef(element: VideoRefElement) {
  const editor = useSlateStatic();
  const { t } = useVideoRefI18n();
  const { contentId } = useVideoRefHost();
  const explicit = isVideoSourceRef(element.source) ? element.source : undefined;
  const inferred = useInferredVideoSource(contentId, !explicit);
  const source = explicit ?? inferred ?? undefined;
  const resolved = useVideoSourceStatus(source);
  const documentKeys = useSlateSelector(editor => documentVideoSources(editor.children).keys);
  const restoreFocus = useCallback(() => {
    restoreVideoRefSelection(editor, element);
  }, [editor, element]);
  const status = resolved.status?.state === "available" ? resolved.status : undefined;
  const audio = status?.media === "audio";
  const videoProviderName = useVideoProviderName(
    status && !audio && isOnlineVideoType(status.metaInfo.type) ? status.metaInfo.type : undefined
  );
  const audioProviderName = useAudioProviderName(
    status && audio && isOnlineAudioType(status.metaInfo.type) ? status.metaInfo.type : undefined
  );
  const providerName = audio ? audioProviderName : videoProviderName;

  const dot = useMemo(() => {
    const keys = documentKeys ? documentKeys.split("|") : [];
    if (keys.length < 2 || !source) return undefined;
    const index = keys.indexOf(videoSourceKey(source));
    return index < 0 ? undefined : DOT_COLORS[index % DOT_COLORS.length];
  }, [documentKeys, source]);

  const title =
    status?.title || element.origin?.title || t(audio ? "unknownAudio" : "unknownVideo");
  const kindLabel = !status
    ? ""
    : status.metaInfo.type === "local"
      ? t("kind.local")
      : status.metaInfo.type === "remote"
        ? t(audio ? "kind.remoteAudio" : "kind.remote")
        : audio && status.metaInfo.type === "recording"
          ? t("kind.recording")
          : t("kind.online", { provider: providerName ?? status.metaInfo.type });
  const problemText =
    resolved.problem === "deleted"
      ? t("status.deleted")
      : resolved.problem === "local-missing"
        ? t("status.localMissing")
        : resolved.problem === "plugin-missing"
          ? t("status.pluginMissing", { provider: providerName ?? "" })
          : resolved.problem === "unlinked"
            ? t("status.unlinked")
            : "";

  return {
    source,
    status,
    problem: resolved.problem,
    problemText,
    title,
    kindLabel,
    dot,
    contentId,
    restoreFocus,
  };
}

/** 把渲染出来的引用登记到所在正文，供右栏列出与滚动定位 */
export function useVideoRefMount(
  contentId: number | undefined,
  source: VideoSourceRef | undefined,
  time: number,
  element: HTMLElement | null
) {
  const key = source ? videoSourceKey(source) : "";
  useEffect(() => {
    if (!contentId || !key || !element) return;
    return registerVideoRefMount(contentId, { sourceKey: key, time, element });
  }, [contentId, key, time, element]);
}

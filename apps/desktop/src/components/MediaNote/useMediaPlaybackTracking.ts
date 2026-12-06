import { mediaNoteT } from "@/components/MediaNote/binding";
import { useEffect, useRef } from "react";
import { toast } from "@tau/ui";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import type { MediaNoteKind } from "@/types/media-note";
import { invalidateMediaNotes } from "./libraryQueries";

const REPORT_INTERVAL_MS = 5000;

export function useMediaPlaybackTracking(options: {
  kind: MediaNoteKind;
  id: number;
  mediaElement: HTMLMediaElement | null;
  enabled: boolean;
  resumeMs?: number;
  resumeRequest?: number;
}) {
  const { kind, id, mediaElement, enabled, resumeMs, resumeRequest } = options;
  const { commands, databaseName, isCurrent } = useMediaNoteCommands();
  const lastReportAtRef = useRef(0);
  const autoNotifiedRef = useRef(false);
  const restoredRequest = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!enabled || !mediaElement || resumeMs == null || !Number.isFinite(resumeMs)) return;
    const request = `${kind}:${id}:${resumeRequest ?? resumeMs}`;
    if (restoredRequest.current === request) return;
    const restore = () => {
      if (!Number.isFinite(mediaElement.duration) || mediaElement.duration <= 0) return;
      mediaElement.currentTime = Math.min(Math.max(0, resumeMs / 1000), mediaElement.duration);
      restoredRequest.current = request;
    };
    if (mediaElement.readyState >= 1) restore();
    mediaElement.addEventListener("loadedmetadata", restore, { once: true });
    return () => mediaElement.removeEventListener("loadedmetadata", restore);
  }, [kind, id, mediaElement, enabled, resumeMs, resumeRequest]);

  useEffect(() => {
    autoNotifiedRef.current = false;
    lastReportAtRef.current = 0;
    if (!enabled || !id) return;
    void commands.recordMediaNoteOpen({ kind, id }).catch(() => undefined);
  }, [kind, id, enabled, commands, databaseName]);

  useEffect(() => {
    if (!enabled || !id || !mediaElement) return;

    let hasPlayed = false;
    let hasPosition = false;
    const flush = (force: boolean) => {
      if (!hasPosition || mediaElement.readyState < 1) return;
      if (
        resumeMs != null &&
        restoredRequest.current !== `${kind}:${id}:${resumeRequest ?? resumeMs}`
      )
        return;
      const now = Date.now();
      if (!force && now - lastReportAtRef.current < REPORT_INTERVAL_MS) return;
      const curSec = mediaElement.currentTime;
      const durSec = mediaElement.duration;
      if (!Number.isFinite(curSec) || curSec < 0) return;
      lastReportAtRef.current = now;
      const durationMs =
        Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec * 1000) : undefined;
      const positionMs = Math.round(curSec * 1000);
      void commands
        .recordMediaNoteProgress({ kind, id, positionMs, durationMs, allowAutoComplete: hasPlayed })
        .then(result => {
          if (isCurrent() && result.watchStatus !== "done") autoNotifiedRef.current = false;
          if (isCurrent() && result.autoCompleted && !autoNotifiedRef.current) {
            autoNotifiedRef.current = true;
            const doneLabel =
              kind === "audio"
                ? mediaNoteT("library.status.audioDone")
                : mediaNoteT("library.status.videoDone");
            toast.success(mediaNoteT("library.status.autoCompleted", { value1: doneLabel }), {
              action: {
                label: mediaNoteT("library.undo"),
                onClick: () => {
                  void commands
                    .batchUpdateMediaNotes({
                      refs: [{ kind, id }],
                      watchStatus: "watching",
                    })
                    .then(() => invalidateMediaNotes(databaseName))
                    .catch(() => toast.error(mediaNoteT("library.status.failed")));
                },
              },
            });
          }
        })
        .catch(() => undefined);
    };

    const onPlaying = () => {
      hasPlayed = true;
      hasPosition = true;
    };
    const onTimeUpdate = () => {
      if (!mediaElement.paused) {
        hasPlayed = true;
        hasPosition = true;
      }
      flush(false);
    };
    const onSeeked = () => {
      hasPosition = true;
      flush(true);
    };
    const onPauseOrEnd = () => flush(true);
    const onEmptied = () => {
      hasPlayed = false;
      hasPosition = false;
      lastReportAtRef.current = 0;
    };
    const onLoadedMeta = () => {
      if (Number.isFinite(mediaElement.duration) && mediaElement.duration > 0) {
        flush(true);
      }
    };

    mediaElement.addEventListener("playing", onPlaying);
    mediaElement.addEventListener("timeupdate", onTimeUpdate);
    mediaElement.addEventListener("seeked", onSeeked);
    mediaElement.addEventListener("pause", onPauseOrEnd);
    mediaElement.addEventListener("ended", onPauseOrEnd);
    mediaElement.addEventListener("loadedmetadata", onLoadedMeta);
    mediaElement.addEventListener("emptied", onEmptied);
    return () => {
      flush(true);
      mediaElement.removeEventListener("playing", onPlaying);
      mediaElement.removeEventListener("timeupdate", onTimeUpdate);
      mediaElement.removeEventListener("seeked", onSeeked);
      mediaElement.removeEventListener("pause", onPauseOrEnd);
      mediaElement.removeEventListener("ended", onPauseOrEnd);
      mediaElement.removeEventListener("loadedmetadata", onLoadedMeta);
      mediaElement.removeEventListener("emptied", onEmptied);
    };
  }, [kind, id, mediaElement, enabled, commands, databaseName, isCurrent, resumeMs, resumeRequest]);
}

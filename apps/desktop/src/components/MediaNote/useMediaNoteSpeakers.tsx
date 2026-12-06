/**
 * 说话人区分（音频笔记、视频笔记共用）：转录完成后按设置自动分离，或在 ⋯ 里手动「区分说话人」；
 * 结果写回转录段的 speakerId，改过的名字存在条目自己的 speakers 里。只分出 1 位时不写说话人。
 */

import { localMediaPath, releaseLocalMedia, type LocalMediaSource } from "./localMedia";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ConfirmDialog, toast } from "@tau/ui";
import { desktopI18n } from "@/app/i18n/runtime";
import {
  getDiarizationStatus,
  installDiarization,
  runDiarization,
} from "@/commands/speaker-diarization";
import useSettingStore from "@/stores/useSettingStore";
import type { TranscriptSegment } from "@/types";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import { isCurrentDatabase } from "@/services/notifications/aiNotify";
import { useMediaNoteI18n } from "./i18n";
import { assignSpeakers, type SpeakerTurn } from "./speakers";
import { SpeakerDialog, type SpeakerDialogTarget } from "./SpeakerDialog";
import type { MediaTranscriptionSelection } from "@/components/VideoNotePanel/TranscriptionOptionsDialog";
import type { MediaNoteKind } from "./types";
import {
  publishSpeakerSaved,
  runSpeakerTask,
  speakerTaskKey,
  speakerTaskProgress,
  subscribeSpeakerSaved,
  subscribeSpeakerTask,
} from "./speakerTasks";

export interface SpeakerRecord {
  id: number;
  transcript?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
  speakers?: Record<string, string>;
}

interface UseMediaNoteSpeakersOptions<T extends SpeakerRecord> {
  media: MediaNoteKind;
  record: T | null;
  onRecord: (record: T) => void;
  getRecord: (id: number) => Promise<T | null>;
  /** 手动区分时取本机媒体文件（远程、在线来源先缓存）；percent 为缓存进度 */
  getLocalPath: (
    signal: AbortSignal,
    onProgress: (percent?: number) => void
  ) => Promise<LocalMediaSource | null>;
  /** 写回转录段（文字不变，只改 speakerId） */
  saveSegments: (
    record: T,
    segments: TranscriptSegment[],
    names?: Record<string, string>
  ) => Promise<T | null>;
  /** 改名弹窗里帮助认人的内容 */
  renderPreview?: (speakerId: string, segments: TranscriptSegment[]) => ReactNode;
}

const formatNumber = (value: number) =>
  value.toLocaleString(desktopI18n.getSnapshot(), { useGrouping: false });

/** 分离结果并进转录段；只有 1 位说话人时去掉编号，转录不出名字行 */
function applyTurns(segments: TranscriptSegment[], turns: SpeakerTurn[]) {
  const assigned = assignSpeakers(segments, turns);
  const count = new Set(assigned.map(item => item.speakerId).filter(Boolean)).size;
  if (!count) throw new Error("No speakers found");
  if (count > 1) return { segments: assigned, count };
  return {
    segments: segments.map(segment => {
      const next = { ...segment };
      delete next.speakerId;
      return next;
    }),
    count,
  };
}

export function useMediaNoteSpeakers<T extends SpeakerRecord>({
  media,
  record,
  onRecord,
  getRecord,
  getLocalPath,
  saveSegments,
  renderPreview,
}: UseMediaNoteSpeakersOptions<T>) {
  const { t } = useMediaNoteI18n();
  const recordRef = useRef(record);
  recordRef.current = record;
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const commands = useMemo(
    () =>
      bindDatabaseCommands(
        { saveSegments, getRecord, getLocalPath },
        { databaseName, connectionId }
      ),
    [saveSegments, getRecord, getLocalPath, databaseName, connectionId]
  );
  const applyRecord = useCallback(
    (saved: T) => {
      if (
        recordRef.current?.id === saved.id &&
        isCurrentDatabase(databaseName) &&
        getDatabaseConnection(databaseName)?.connectionId === connectionId
      )
        onRecord(saved);
    },
    [onRecord, databaseName, connectionId]
  );
  const key = speakerTaskKey(media, databaseName, connectionId, record?.id);
  const subscribeTask = useCallback(
    (listener: () => void) => subscribeSpeakerTask(key, listener),
    [key]
  );
  const manualProgress = useSyncExternalStore(subscribeTask, () => speakerTaskProgress(key));
  const [autoProgress, setDiarizing] = useState<string | null>(null);
  const diarizing = manualProgress ?? autoProgress;
  const latest = useRef({ commands, record, applyRecord });
  latest.current = { commands, record, applyRecord };
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeSpeakerSaved(key, () => {
      const { commands, record, applyRecord } = latest.current;
      if (!record) return;
      void commands
        .getRecord(record.id)
        .then(saved => active && saved && applyRecord(saved))
        .catch(error => console.error("Failed to refresh speakers:", error));
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [key]);
  const [confirm, setConfirm] = useState<
    { kind: "download"; bytes: number } | { kind: "rerun" } | null
  >(null);
  const [target, setTarget] = useState<SpeakerDialogTarget | null>(null);

  const segments = record?.transcriptSegments;
  const names = record?.speakers;
  // 没改过的名字叫「说话人 N」；依赖 names 以便改名后刷新
  const speakerName = useCallback(
    (speakerId: string) =>
      names?.[speakerId] || t("speakers.name", { number: speakerId.replace(/^S/, "") }),
    [t, names]
  );
  const speakerIds = useMemo(
    () => [...new Set((segments ?? []).flatMap(item => (item.speakerId ? [item.speakerId] : [])))],
    [segments]
  );
  const hasSpeakers = speakerIds.length > 0;

  const resetNames = useCallback(
    async (current: T, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const saved = await commands.saveSegments(current, current.transcriptSegments ?? [], {});
      if (!saved) throw new Error("Transcript changed");
      if (saved && !signal?.aborted) applyRecord(saved);
    },
    [commands, applyRecord]
  );
  const announce = (count: number) =>
    count > 1
      ? toast.success(t("speakers.done", { count, number: formatNumber(count) }))
      : toast.info(t("speakers.single"));

  // 转录后自动区分（设置开关或本次转录设置）；失败只提示，不影响转录落库
  const refineSegments = useCallback(
    async (
      audioPath: string,
      transcribed: TranscriptSegment[],
      selection: MediaTranscriptionSelection,
      signal: AbortSignal
    ) => {
      const enabled =
        selection.diarize ?? useSettingStore.getState().setting.transcription.diarizeSpeakers;
      const current = record;
      if (!enabled || !current || !transcribed.length) return transcribed;
      try {
        const status = await getDiarizationStatus();
        if (!status.installed) {
          toast.info(t("speakers.notInstalled"));
          return transcribed;
        }
        setDiarizing(t("menu.speakersRunning"));
        const result = applyTurns(
          transcribed,
          await runDiarization(audioPath, selection.speakerCount, signal)
        );
        await resetNames(current, signal);
        if (result.count < 2) toast.info(t("speakers.single"));
        return result.segments;
      } catch (error) {
        if (signal.aborted) return transcribed;
        console.error("Speaker diarization failed:", error);
        toast.error(t("speakers.failed"));
        return transcribed;
      } finally {
        setDiarizing(null);
      }
    },
    [t, record, resetNames]
  );
  // 手动区分：首次使用先下载说话人模型；已改过名字时先确认会被覆盖
  const identify = async (confirmed: "download" | "rerun" | null = null) => {
    const current = record;
    const transcribed = current?.transcriptSegments;
    if (!current || !transcribed?.length) return void toast.info(t("speakers.needTranscript"));
    if (speakerTaskProgress(key)) return;
    const status = await getDiarizationStatus().catch(error => {
      console.error("Failed to read speaker model status:", error);
      toast.error(t("speakers.failed"));
      return null;
    });
    if (!status) return;
    if (!status.supported) return void toast.error(t("speakers.unsupported"));
    if (!status.installed && confirmed !== "download")
      return setConfirm({ kind: "download", bytes: status.bytes });
    if (
      (Object.keys(current.speakers ?? {}).length ||
        transcribed.some(segment => segment.speakerId)) &&
      !confirmed
    )
      return setConfirm({ kind: "rerun" });
    await runSpeakerTask(key, t("speakers.preparing"), async (signal, report) => {
      let localSource: LocalMediaSource | null = null;
      try {
        if (!status.installed)
          await installDiarization((received, total) =>
            report(
              t("speakers.downloading", {
                percent: formatNumber(total ? Math.floor((received / total) * 100) : 0),
              })
            )
          );
        signal.throwIfAborted();
        report(t("speakers.preparing"));
        localSource = await commands.getLocalPath(signal, percent =>
          report(
            typeof percent === "number"
              ? t("speakers.preparingPercent", { percent: formatNumber(Math.floor(percent)) })
              : t("speakers.preparing")
          )
        );
        signal.throwIfAborted();
        if (!localSource) throw new Error("media file unavailable");
        report(t("menu.speakersRunning"));
        const result = applyTurns(
          transcribed,
          await runDiarization(localMediaPath(localSource), undefined, signal)
        );
        signal.throwIfAborted();
        const saved = await commands.saveSegments(current, result.segments, {});
        publishSpeakerSaved(key);
        if (!saved) return void toast.info(t("speakers.changed"));
        announce(result.count);
      } catch (error) {
        if (signal.aborted) return;
        console.error("Speaker diarization failed:", error);
        toast.error(t("speakers.failed"));
      } finally {
        await releaseLocalMedia(localSource);
      }
    });
  };

  /** 改说话人归属后写回转录；names 给出时一并更新名字 */
  const saveSpeakerSegments = async (
    next: TranscriptSegment[],
    nextNames?: Record<string, string>
  ) => {
    const current = record;
    if (!current) return;
    try {
      const saved = await commands.saveSegments(current, next, nextNames);
      publishSpeakerSaved(key);
      if (!saved) return void toast.info(t("speakers.changed"));
      applyRecord(saved);
    } catch (error) {
      console.error("Failed to save speakers:", error);
      toast.error(t("speakers.saveFailed"));
    }
  };
  const rename = (speakerId: string, name: string) => {
    const current = record;
    if (!current) return;
    const next = { ...current.speakers, [speakerId]: name };
    if (!name) delete next[speakerId];
    void saveSpeakerSegments(current.transcriptSegments ?? [], next);
  };
  const merge = (from: string, into: string) => {
    const current = record;
    if (!current?.transcriptSegments) return;
    const next = { ...current.speakers };
    delete next[from];
    void saveSpeakerSegments(
      current.transcriptSegments.map(item =>
        item.speakerId === from ? { ...item, speakerId: into } : item
      ),
      next
    );
  };
  const reassign = (segmentIndex: number, speakerId: string) => {
    const current = record;
    if (!current?.transcriptSegments || segmentIndex < 0) return;
    void saveSpeakerSegments(
      current.transcriptSegments.map((item, index) =>
        index === segmentIndex ? { ...item, speakerId } : item
      )
    );
  };

  // 摘录带上说话人名（区分了说话人时）
  const quoteText = useCallback(
    (segment: TranscriptSegment, text = segment.text) =>
      segment.speakerId ? `${text} —— ${speakerName(segment.speakerId)}` : text,
    [speakerName]
  );

  /** 交给 TranscriptColumn：名字行与「改归说话人」 */
  const columnProps = hasSpeakers
    ? {
        speakers: {
          nameOf: speakerName,
          onRename: (speakerId: string) => setTarget({ kind: "speaker", speakerId }),
        },
        onReassign: (segment: TranscriptSegment) =>
          setTarget({
            kind: "segment",
            segmentIndex: segments?.indexOf(segment) ?? -1,
            speakerId: segment.speakerId,
          }),
      }
    : {};

  const dialogs = (
    <>
      <ConfirmDialog
        open={confirm != null}
        onOpenChange={open => !open && setConfirm(null)}
        title={confirm?.kind === "download" ? t("speakers.download") : t("menu.speakers")}
        description={
          confirm?.kind === "download"
            ? t("speakers.downloadHint", { size: formatNumber(Math.ceil(confirm.bytes / 1e6)) })
            : t("speakers.rerunConfirm")
        }
        confirmText={confirm?.kind === "download" ? t("speakers.download") : t("menu.speakers")}
        onConfirm={() => {
          const kind = confirm?.kind ?? null;
          setConfirm(null);
          void identify(kind);
        }}
      />
      <SpeakerDialog
        target={target}
        speakerIds={speakerIds}
        nameOf={speakerName}
        onClose={() => setTarget(null)}
        onRename={rename}
        onMerge={merge}
        onReassign={reassign}
        renderPreview={
          renderPreview && segments ? speakerId => renderPreview(speakerId, segments) : undefined
        }
      />
    </>
  );

  return {
    diarizing,
    /** ⋯ 菜单里「区分说话人」的文字：进行中时显示当前进度 */
    menuLabel: diarizing ?? t("menu.speakers"),
    speakerName,
    quoteText,
    refineSegments,
    identify,
    columnProps,
    dialogs,
  };
}

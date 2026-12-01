/**
 * 说话人区分：转录完成后按设置自动分离，或在 ⋯ 里手动「区分说话人」。
 * 异步任务捕获所属条目与资料库，结果写回转录段的 speakerId，改过的名字存在条目的 speakers 里。
 */

import { useCallback, useMemo, useRef, useState } from "react";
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

export interface SpeakerRecord {
  id: number;
  transcript?: string;
  transcriptSegments?: TranscriptSegment[];
  transcriptWordSegments?: TranscriptSegment[];
  speakers?: Record<string, string>;
}

interface UseMediaNoteSpeakersOptions<T extends SpeakerRecord> {
  record: T | null;
  onRecord: (record: T) => void;
  /** 手动区分时取本机媒体文件（远程、在线来源先缓存）；percent 为缓存进度 */
  getLocalPath: (
    signal: AbortSignal,
    onProgress: (percent?: number) => void
  ) => Promise<string | null>;
  /** 写回转录段（文字不变，只改 speakerId） */
  saveSegments: (record: T, segments: TranscriptSegment[]) => Promise<T | null>;
  saveNames: (id: number, names: Record<string, string>) => Promise<T | null>;
}

const formatNumber = (value: number) =>
  value.toLocaleString(desktopI18n.getSnapshot(), { useGrouping: false });

function applyTurns(segments: TranscriptSegment[], turns: SpeakerTurn[]) {
  const assigned = assignSpeakers(segments, turns);
  const count = new Set(assigned.map(item => item.speakerId).filter(Boolean)).size;
  return { segments: assigned, count };
}

export function useMediaNoteSpeakers<T extends SpeakerRecord>({
  record,
  onRecord,
  getLocalPath,
  saveSegments,
  saveNames,
}: UseMediaNoteSpeakersOptions<T>) {
  const { t } = useMediaNoteI18n();
  const recordRef = useRef(record);
  recordRef.current = record;
  const databaseName = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(databaseName);
  const commands = useMemo(
    () =>
      bindDatabaseCommands(
        { saveSegments, saveNames, getLocalPath },
        { databaseName, connectionId }
      ),
    [saveSegments, saveNames, getLocalPath, databaseName, connectionId]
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
  const [diarizing, setDiarizing] = useState<string | null>(null);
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
    async (id: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      const saved = await commands.saveNames(id, {});
      if (saved && !signal?.aborted) applyRecord(saved);
    },
    [commands, applyRecord]
  );
  const announce = (count: number) =>
    toast.success(t("speakers.done", { count, number: formatNumber(count) }));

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
        await resetNames(current.id, signal);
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
    const signal = new AbortController().signal;
    const status = await getDiarizationStatus();
    if (!status.supported) return void toast.error(t("speakers.unsupported"));
    if (!status.installed && confirmed !== "download")
      return setConfirm({ kind: "download", bytes: status.bytes });
    if (Object.keys(current.speakers ?? {}).length && !confirmed)
      return setConfirm({ kind: "rerun" });
    try {
      if (!status.installed)
        await installDiarization((received, total) =>
          setDiarizing(
            t("speakers.downloading", {
              percent: formatNumber(total ? Math.floor((received / total) * 100) : 0),
            })
          )
        );
      setDiarizing(t("menu.speakersRunning"));
      const localPath = await commands.getLocalPath(signal, () => undefined);
      if (!localPath) throw new Error("media file unavailable");
      setDiarizing(t("menu.speakersRunning"));
      const result = applyTurns(transcribed, await runDiarization(localPath));
      const saved = await commands.saveSegments(current, result.segments);
      if (!saved) throw new Error("save failed");
      applyRecord(saved);
      await resetNames(current.id);
      announce(result.count);
    } catch (error) {
      console.error("Speaker diarization failed:", error);
      toast.error(t("speakers.failed"));
    } finally {
      setDiarizing(null);
    }
  };

  /** 改说话人归属后写回转录；names 给出时一并更新名字 */
  const saveSpeakerSegments = async (
    next: TranscriptSegment[],
    nextNames?: Record<string, string>
  ) => {
    const current = record;
    if (!current) return;
    try {
      let saved = await commands.saveSegments(current, next);
      if (saved && nextNames) saved = await commands.saveNames(current.id, nextNames);
      if (!saved) throw new Error("save failed");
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
    void commands
      .saveNames(current.id, next)
      .then(saved => saved && applyRecord(saved))
      .catch(() => toast.error(t("speakers.saveFailed")));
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

import { useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemoizedFn } from "ahooks";
import { callPluginAudio } from "@/commands/plugin-audio";
import { importAudioNoteCaptions } from "@/commands/audio-notes";
import { useAudioProviders } from "@/hooks/useAudioProviders";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { useDatabaseConnectionId } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { isOnlineAudioMeta, onlineAudioRef } from "@/types/online-audio";
import type { AudioNote } from "@/types";
import type { TranscriptPatch } from "@/components/MediaNote/useMediaNoteTranscription";

/** 首次打开空白音频笔记时读取平台字幕，已保存或手动转录的内容始终优先。 */
export function useAudioNoteCaptions(
  audioNote: AudioNote | null,
  manualTranscription: boolean,
  onSaved: (patch: TranscriptPatch) => void
) {
  const database = useSettingStore(state => state.setting.database.active);
  const connectionId = useDatabaseConnectionId(database);
  const queryClient = useQueryClient();
  const { providers } = useAudioProviders();
  const meta = audioNote?.metaInfo;
  const isOnline = isOnlineAudioMeta(meta);
  const providerId = isOnline ? meta.type : undefined;
  const hasTranscript = !!audioNote?.transcript?.trim() || !!audioNote?.transcriptSegments?.length;
  const available = Boolean(providerId && providers.some(item => item.id === providerId));
  const ref = isOnline ? onlineAudioRef(meta) : null;
  const refKey = JSON.stringify(ref);
  const queryKey = useMemo(
    () => [
      "audio-note-captions",
      database,
      connectionId,
      audioNote?.id,
      audioNote?.createTime,
      providerId,
      refKey,
    ],
    [database, connectionId, audioNote?.id, audioNote?.createTime, providerId, refKey]
  );
  const enabled = available && !!connectionId && !hasTranscript && !manualTranscription;
  const current = useRef({ queryKey, enabled });
  current.current = { queryKey, enabled };
  useEffect(() => {
    if (!enabled) void queryClient.cancelQueries({ queryKey, exact: true });
  }, [enabled, queryClient, queryKey]);
  const query = useQuery({
    queryKey,
    enabled,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!audioNote || !providerId || !ref || !connectionId) return null;
      const scoped = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const commands = bindDatabaseCommands(
        { importAudioNoteCaptions },
        { databaseName: database, connectionId, signal: scoped }
      );
      const captions = await callPluginAudio(
        { kind: "captions", pluginId: providerId, ref },
        scoped
      );
      scoped.throwIfAborted();
      if (
        !captions ||
        !current.current.enabled ||
        current.current.queryKey !== queryKey ||
        getDatabaseConnection(database)?.connectionId !== connectionId
      )
        return null;
      const saved = await commands.importAudioNoteCaptions(
        audioNote.id,
        audioNote.updateTime,
        captions
      );
      scoped.throwIfAborted();
      return saved;
    },
  });
  const notifySaved = useMemoizedFn(onSaved);
  useEffect(() => {
    const saved = query.data;
    if (!saved || !enabled || getDatabaseConnection(database)?.connectionId !== connectionId)
      return;
    notifySaved({
      transcript: saved.transcript ?? "",
      transcriptSegments: saved.transcriptSegments ?? [],
      transcriptWordSegments: undefined,
    });
  }, [query.data, enabled, database, connectionId, notifySaved]);
  return query.isFetching && enabled;
}

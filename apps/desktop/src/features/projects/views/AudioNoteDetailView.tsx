import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { usePageParams } from "@/page/PageProvider";
import AudioNoteView from "../components/ProjectView/AudioNoteView";
import { MediaDetailMetaPill } from "@/features/media-notes/components/MediaDetailMetaPill";

export function AudioNoteDetailView() {
  const { connectionId } = useMediaNoteCommands();
  const params = usePageParams<{ id: number; audioNoteItemId?: number; title?: string }>();
  return (
    <AudioNoteView
      key={`${params.id}:${connectionId}`}
      audioNoteId={params.id}
      embeddedTitle={params.title}
      initialNoteItemId={params.audioNoteItemId}
      pageKey="audio-note-detail"
      headerExtra={<MediaDetailMetaPill kind="audio" id={params.id} />}
    />
  );
}

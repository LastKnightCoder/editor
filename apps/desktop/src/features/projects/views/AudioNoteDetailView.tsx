import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { usePageParams } from "@/page/PageProvider";
import AudioNoteView from "../components/ProjectView/AudioNoteView";
import { MediaDetailMetaPill } from "@/features/media-notes/components/MediaDetailMetaPill";

export function AudioNoteDetailView() {
  const { connectionId } = useMediaNoteCommands();
  const params = usePageParams<{ id: number; audioNoteItemId?: number; title?: string }>();
  return (
    <div className="flex h-full min-h-0 w-full flex-col px-4 pt-1 pb-4">
      <div className="tau-sheet bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <AudioNoteView
          key={`${params.id}:${connectionId}`}
          audioNoteId={params.id}
          embeddedTitle={params.title}
          initialNoteItemId={params.audioNoteItemId}
          pageKey="audio-note-detail"
          headerExtra={<MediaDetailMetaPill kind="audio" id={params.id} />}
        />
      </div>
    </div>
  );
}

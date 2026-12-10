import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import { usePageParams } from "@/page/PageProvider";
import VideoNoteView from "@/features/projects/components/ProjectView/VideoNoteView";
import { MediaDetailMetaPill } from "../components/MediaDetailMetaPill";

export function VideoNoteDetailView() {
  const { connectionId } = useMediaNoteCommands();
  const params = usePageParams<{
    id: number;
    videoNoteItemId?: number;
    title?: string;
  }>();
  return (
    <div className="flex h-full min-h-0 w-full flex-col px-4 pt-1 pb-4">
      <div className="tau-sheet bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <VideoNoteView
          key={`${params.id}:${connectionId}`}
          videoNoteId={params.id}
          embeddedTitle={params.title}
          initialNoteItemId={params.videoNoteItemId}
          pageKey="video-note-detail"
          headerExtra={<MediaDetailMetaPill kind="video" id={params.id} />}
        />
      </div>
    </div>
  );
}

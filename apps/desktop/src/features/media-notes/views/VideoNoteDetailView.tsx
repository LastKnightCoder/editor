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
    <VideoNoteView
      key={`${params.id}:${connectionId}`}
      videoNoteId={params.id}
      embeddedTitle={params.title}
      initialNoteItemId={params.videoNoteItemId}
      pageKey="video-note-detail"
      headerExtra={<MediaDetailMetaPill kind="video" id={params.id} />}
    />
  );
}

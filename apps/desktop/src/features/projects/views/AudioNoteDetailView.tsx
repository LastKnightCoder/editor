import { usePageParams } from "@/page/PageProvider";
import AudioNoteView from "../components/ProjectView/AudioNoteView";

export function AudioNoteDetailView() {
  const params = usePageParams<{ id: number; title?: string }>();
  return (
    <AudioNoteView
      audioNoteId={params.id}
      embeddedTitle={params.title}
      pageKey="audio-note-detail"
    />
  );
}

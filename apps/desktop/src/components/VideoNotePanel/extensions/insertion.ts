import { Editor, Transforms } from "slate";
import { createParagraph } from "@tau/editor/api/paragraph";
import { toast } from "@tau/ui";
import { videoSurfaceT } from "@/services/video-surface.binding";

export function ensureVideoNoteSelection(editor: Editor) {
  if (editor.children.length === 0) {
    Transforms.insertNodes(editor, createParagraph(), { at: [0], select: true });
  }
  if (!editor.selection) Transforms.select(editor, Editor.end(editor, []));
}

export class VideoFrameUnavailable extends Error {
  constructor() {
    super("Video frame capture returned no image");
    this.name = "VideoFrameUnavailable";
  }
}

export function reportVideoNoteInsertionError(error: unknown) {
  console.error("[video-note] Failed to insert note content:", error);
  toast.error(
    videoSurfaceT(
      error instanceof VideoFrameUnavailable ? "insert.screenshotUnavailable" : "insert.failed"
    )
  );
}

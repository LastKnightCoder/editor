import { useRef } from "react";
import type { Descendant } from "slate";
import type { EditorRef } from "@tau/editor";
import Editor from "@/components/ContentEditor";
import { EditorBottomSpace } from "@/components/EditorBottomSpace";

interface DocumentNoteStageProps {
  contentId: number | null;
  noteId?: number;
  content: Descendant[];
  onChange: (next: Descendant[]) => void;
  onBlur: () => void;
}

export function DocumentNoteStage({
  contentId,
  noteId,
  content,
  onChange,
  onBlur,
}: DocumentNoteStageProps) {
  const editorRef = useRef<EditorRef>(null);

  return (
    <>
      <Editor
        contentId={contentId || undefined}
        ref={editorRef}
        initValue={content}
        onChange={onChange}
        onBlur={onBlur}
        readonly={false}
        editingContext={{ entityType: "vl-note", entityId: noteId }}
      />
      <EditorBottomSpace editorRef={editorRef} grow />
    </>
  );
}

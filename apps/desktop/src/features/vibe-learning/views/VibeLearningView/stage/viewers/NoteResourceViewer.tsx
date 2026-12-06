import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Descendant } from "slate";
import { ErrorBoundary, FadeScroll, toast } from "@tau/ui";
import { getContentById } from "@/commands";
import Editor from "@/components/ContentEditor";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import type { NoteSourceMeta, VLResource } from "@/types/vibe-learning";

const t = notebookTranslator.t;

function parseNoteMeta(resource: VLResource): NoteSourceMeta | null {
  if (resource.sourceType !== "note" || !resource.sourceMetaInfo) return null;
  try {
    return JSON.parse(resource.sourceMetaInfo) as NoteSourceMeta;
  } catch {
    return null;
  }
}

/** 来自笔记的资料：就地编辑原笔记（实时保存） */
export function NoteResourceViewer({ resource }: { resource: VLResource }) {
  useNotebookI18n();
  const meta = useMemo(() => parseNoteMeta(resource), [resource]);
  const [content, setContent] = useState<Descendant[] | null>(null);
  const [loading, setLoading] = useState(Boolean(meta));

  useEffect(() => {
    if (!meta) {
      setLoading(false);
      setContent(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setContent(null);
    getContentById(meta.contentId)
      .then(data => {
        if (!cancelled && data) setContent(data.content);
      })
      .catch(err => {
        if (cancelled) return;
        console.error("Failed to load note content:", err);
        toast.error(t("resource.loadNoteFailed"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [meta]);

  if (!meta) {
    return (
      <div className="text-tau-meta text-ink-3 flex flex-1 items-center justify-center">
        {t("resource.invalidNote")}
      </div>
    );
  }
  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="text-ink-3 size-5 animate-spin" strokeWidth={1.75} />
      </div>
    );
  }
  if (!content) {
    return (
      <div className="text-tau-meta text-ink-3 flex flex-1 items-center justify-center">
        {t("resource.noteMissing")}
      </div>
    );
  }
  return (
    <FadeScroll className="min-h-0 flex-1">
      <div className="mx-auto max-w-[760px] px-10 pt-2 pb-16">
        <ErrorBoundary>
          <Editor
            key={meta.contentId}
            contentId={meta.contentId}
            initValue={content}
            readonly={false}
            onChange={next => {
              setContent(next);
            }}
            editingContext={{ entityType: "vl-resource", entityId: meta.originalId }}
          />
        </ErrorBoundary>
      </div>
    </FadeScroll>
  );
}

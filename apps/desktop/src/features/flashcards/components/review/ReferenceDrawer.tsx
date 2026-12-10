import { flashcardsTranslator, useFlashcardsI18n } from "../../i18n";
import { useOverlayDismiss } from "@/page/PageProvider";
import type {
  Flashcard,
  FlashcardReference,
  FlashcardSourceAnchor,
  FlashcardSourceContextSnippet,
} from "@/types";
import { getFlashcardSourceContext } from "@/commands/flashcard";
import { Button, Drawer, Loading, useRetainedValue } from "@tau/ui";
import { ExternalLink, FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { RichContent } from "../CardContent";
import { jumpToFlashcardSourceAnchor } from "../../services/sourceAnchorNavigation";

/** 复习时的参考资料与原处块语境（非模态 Drawer，按需加载；Esc 经页面浮层仲裁逐层关闭） */
export function ReferenceDrawer({
  reference,
  sourceAnchor,
  loadCard,
  onClose,
}: {
  reference: FlashcardReference | null;
  sourceAnchor?: FlashcardSourceAnchor | null;
  loadCard?: (cardId: number) => Promise<Flashcard | null>;
  onClose(): void;
}) {
  useFlashcardsI18n();
  const open = reference !== null || Boolean(sourceAnchor);
  useOverlayDismiss(onClose, open);
  const currentRef = useRetainedValue(reference);
  const currentAnchor = useRetainedValue(sourceAnchor ?? null);

  const [hydrated, setHydrated] = useState<{
    refId: number;
    content: FlashcardReference["content"] | null;
  } | null>(null);
  const [anchorContext, setAnchorContext] = useState<FlashcardSourceContextSnippet | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (sourceAnchor) {
      let cancelled = false;
      setLoading(true);
      setAnchorContext(null);
      void getFlashcardSourceContext(sourceAnchor)
        .then(snippet => {
          if (!cancelled) setAnchorContext(snippet);
        })
        .catch(() => {
          if (!cancelled) {
            setAnchorContext({
              title: sourceAnchor.title,
              hitBlock: sourceAnchor.excerpt,
            });
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (
      !reference ||
      reference.content !== undefined ||
      reference.hasContent === false ||
      !loadCard
    ) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void loadCard(reference.cardId)
      .then(full => {
        if (cancelled || !full) return;
        const matched = full.references.find(r => r.id === reference.id);
        setHydrated({ refId: reference.id, content: matched?.content ?? null });
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reference, sourceAnchor, loadCard]);

  const isAnchorMode = Boolean(sourceAnchor || (!reference && currentAnchor));

  const resolvedContent =
    currentRef?.content !== undefined
      ? currentRef.content
      : hydrated && currentRef && hydrated.refId === currentRef.id
        ? hydrated.content
        : null;

  const title = isAnchorMode
    ? currentAnchor?.title || flashcardsTranslator.t("ui.sourceCitations")
    : currentRef?.title || flashcardsTranslator.t("ui.untitledReference");

  return (
    <Drawer
      modal={false}
      open={open}
      onOpenChange={next => !next && onClose()}
      size="sm"
      label={
        isAnchorMode
          ? flashcardsTranslator.t("source.contextLabel")
          : flashcardsTranslator.t("ui.references")
      }
      icon={<FileText className="text-ink-3 mt-[5px] size-[15px]" strokeWidth={1.75} />}
      title={title}
      bodyClassName="text-[14px] leading-[1.75]"
    >
      {isAnchorMode ? (
        <div className="flex flex-col gap-3">
          {currentAnchor && (
            <div className="flex items-center justify-between gap-2">
              {anchorContext?.locationLabel ? (
                <span className="bg-hover text-ink-2 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium">
                  {anchorContext.locationLabel}
                </span>
              ) : (
                <span />
              )}
              <Button
                size="sm"
                variant="primary"
                icon={ExternalLink}
                onClick={() => void jumpToFlashcardSourceAnchor(currentAnchor)}
              >
                {flashcardsTranslator.t("source.jump")}
              </Button>
            </div>
          )}
          {loading && !anchorContext ? (
            <div className="py-8">
              <Loading />
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 text-[13.5px] leading-[1.75]">
              {anchorContext?.prevBlock && (
                <p className="text-ink-3 rounded-[10px] px-3 py-2 whitespace-pre-wrap">
                  {anchorContext.prevBlock}
                </p>
              )}
              {anchorContext?.hitBlock ? (
                <div className="bg-accent-soft text-ink-1 rounded-[10px] px-3 py-2.5 whitespace-pre-wrap">
                  <div className="text-accent-text mb-1 text-[11px] font-semibold">
                    {flashcardsTranslator.t("source.matchedBlock")}
                  </div>
                  {anchorContext.hitBlock}
                </div>
              ) : (
                <p className="text-ink-3 py-4 text-[13px]">
                  {flashcardsTranslator.t("source.noSnippet")}
                </p>
              )}
              {anchorContext?.nextBlock && (
                <p className="text-ink-3 rounded-[10px] px-3 py-2 whitespace-pre-wrap">
                  {anchorContext.nextBlock}
                </p>
              )}
            </div>
          )}
        </div>
      ) : loading && !resolvedContent ? (
        <div className="py-8">
          <Loading />
        </div>
      ) : (
        resolvedContent && <RichContent key={currentRef?.id} content={resolvedContent.content} />
      )}
    </Drawer>
  );
}

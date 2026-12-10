import { flashcardsTranslator, useFlashcardsI18n } from "../../i18n";
import { useOverlayDismiss } from "@/page/PageProvider";
import type { Flashcard, FlashcardReference } from "@/types";
import { Drawer, Loading, useRetainedValue } from "@tau/ui";
import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { RichContent } from "../CardContent";

/** 复习时的参考资料（非模态 Drawer，按需加载正文；Esc 经页面浮层仲裁逐层关闭） */
export function ReferenceDrawer({
  reference,
  loadCard,
  onClose,
}: {
  reference: FlashcardReference | null;
  loadCard?: (cardId: number) => Promise<Flashcard | null>;
  onClose(): void;
}) {
  useFlashcardsI18n();
  const open = reference !== null;
  useOverlayDismiss(onClose, open);
  const current = useRetainedValue(reference);
  const [hydrated, setHydrated] = useState<{
    refId: number;
    content: FlashcardReference["content"] | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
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
  }, [reference, loadCard]);

  const resolvedContent =
    current?.content !== undefined
      ? current.content
      : hydrated && current && hydrated.refId === current.id
        ? hydrated.content
        : null;

  return (
    <Drawer
      modal={false}
      open={open}
      onOpenChange={next => !next && onClose()}
      size="sm"
      label={flashcardsTranslator.t("ui.references")}
      icon={<FileText className="text-ink-3 mt-[5px] size-[15px]" strokeWidth={1.75} />}
      title={current?.title || flashcardsTranslator.t("ui.untitledReference")}
      bodyClassName="text-[14px] leading-[1.75]"
    >
      {loading && !resolvedContent ? (
        <div className="py-8">
          <Loading />
        </div>
      ) : (
        resolvedContent && <RichContent key={current?.id} content={resolvedContent.content} />
      )}
    </Drawer>
  );
}

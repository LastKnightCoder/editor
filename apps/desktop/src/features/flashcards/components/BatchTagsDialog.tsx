/**
 * 桌面批量三态标签弹窗：✓ 全有 / − 部分已有 / 空 无，支持新增标签并同步批量写入。
 */

import { useMemo, useState } from "react";
import type { Flashcard } from "@/types";
import { Button, Checkbox, Dialog, DialogBody, Input } from "@tau/ui";
import { Tag as TagIcon } from "lucide-react";
import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";

export function BatchTagsDialog({
  open,
  cards,
  allTags,
  onToggleTag,
  onClose,
}: {
  open: boolean;
  cards: Flashcard[];
  allTags: string[];
  onToggleTag(tag: string, add: boolean): Promise<void>;
  onClose(): void;
}) {
  useFlashcardsI18n();
  const [draftTag, setDraftTag] = useState("");
  const [busyTag, setBusyTag] = useState<string | null>(null);

  const tags = useMemo(() => {
    const set = new Set<string>(allTags);
    for (const c of cards) for (const t of c.tags) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allTags, cards]);

  const handleToggle = async (tag: string, add: boolean) => {
    if (busyTag) return;
    setBusyTag(tag);
    try {
      await onToggleTag(tag, add);
    } finally {
      setBusyTag(null);
    }
  };

  const commitNewTag = async () => {
    const clean = draftTag.trim();
    if (!clean) return;
    setDraftTag("");
    await handleToggle(clean, true);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={flashcardsTranslator.t("ui.batchTagsTitle")}
      subtitle={flashcardsTranslator.t("ui.batchTagsHint")}
      icon={<TagIcon />}
      width={400}
      footer={
        <Button variant="primary" onClick={onClose}>
          {flashcardsTranslator.t("ui.done")}
        </Button>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-3">
          <Input
            value={draftTag}
            onChange={e => setDraftTag(e.target.value)}
            placeholder={flashcardsTranslator.t("ui.addNewTag")}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void commitNewTag();
              }
            }}
          />
          <div className="flex max-h-[260px] flex-col gap-1 overflow-y-auto">
            {tags.map(tag => {
              const count = cards.filter(c => c.tags.includes(tag)).length;
              const allHave = cards.length > 0 && count === cards.length;
              const someHave = count > 0 && count < cards.length;
              return (
                <div
                  key={tag}
                  className="hover:bg-hover flex items-center justify-between rounded-[8px] px-2 py-1.5"
                >
                  <Checkbox
                    checked={allHave}
                    indeterminate={someHave}
                    disabled={busyTag !== null}
                    onChange={() => void handleToggle(tag, !allHave)}
                    label={<span className="text-[13px]">#{tag}</span>}
                  />
                  <span className="text-ink-3 text-[11.5px] tabular-nums">
                    {count}/{cards.length}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </DialogBody>
    </Dialog>
  );
}

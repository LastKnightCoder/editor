import { useEffect, useRef, useState } from "react";
import { BottomSheet } from "../../../components/BottomSheet";
import { useTodoI18n } from "../i18n";
import { normalizeTagList } from "./TodoPriorityBadge";

type TagPickerSheetProps = {
  open: boolean;
  value: string[];
  suggestions: string[];
  onChange: (next: string[]) => void | boolean | Promise<void | boolean>;
  onClose: () => void;
};

export function TagPickerSheet({
  open,
  value,
  suggestions,
  onChange,
  onClose,
}: TagPickerSheetProps) {
  const { t } = useTodoI18n();
  const [input, setInput] = useState("");
  const [draft, setDraft] = useState(value);
  const draftRef = useRef(value);
  const [saving, setSaving] = useState(false);
  const writeTail = useRef<Promise<boolean>>(Promise.resolve(true));
  const writeVersion = useRef(0);
  const wasOpen = useRef(false);

  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    setInput("");
    if (saving) return;
    setDraft(value);
    draftRef.current = value;
  }, [open, value, saving]);

  const selected = new Set(draft);
  const allOptions = normalizeTagList([...draft, ...suggestions]);

  const saveSelection = (next: string[]) => {
    draftRef.current = next;
    setDraft(next);
    setSaving(true);
    const version = ++writeVersion.current;
    const write = writeTail.current.then(async () => {
      try {
        return (await onChange(next)) !== false;
      } catch (error) {
        console.error("保存待办标签失败", error);
        return false;
      } finally {
        if (version === writeVersion.current) setSaving(false);
      }
    });
    writeTail.current = write;
    return write;
  };

  const finish = async () => {
    const saved = await writeTail.current;
    if (saved || (await saveSelection(draftRef.current))) onClose();
  };

  const handleAdd = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    void saveSelection(normalizeTagList([...draftRef.current, trimmed]));
    setInput("");
  };

  const toggleTag = (tag: string) => {
    const current = draftRef.current;
    if (current.includes(tag)) {
      void saveSelection(current.filter(t => t !== tag));
    } else {
      void saveSelection(normalizeTagList([...current, tag]));
    }
  };

  return (
    <BottomSheet open={open} title={t("tags.manage")} onClose={onClose}>
      <div className="flex gap-2">
        <input
          type="text"
          aria-label={t("tags.label")}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder={t("tags.placeholder")}
          className="input-base min-w-0 flex-1 px-3.5"
        />
        <button
          type="button"
          onClick={handleAdd}
          disabled={!input.trim()}
          className="bg-accent text-ink-inverse h-11 shrink-0 rounded-full px-4 text-sm font-bold disabled:opacity-40"
        >
          {t("tags.confirmAdd")}
        </button>
      </div>

      <div className="text-ink-3 mt-4 mb-2 text-[11.5px] font-extrabold">{t("tags.existing")}</div>
      {allOptions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {allOptions.map(tag => {
            const active = selected.has(tag);
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={active}
                onClick={() => toggleTag(tag)}
                className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-accent-text"
                    : "border-line-1 bg-page text-ink-2"
                }`}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="text-ink-3 py-3 text-xs">{t("tags.empty")}</div>
      )}

      <button
        type="button"
        onClick={() => void finish()}
        disabled={saving}
        className="bg-page text-ink-1 mt-5 h-11 w-full rounded-full text-sm font-bold disabled:opacity-40"
      >
        {t("tags.done")}
      </button>
    </BottomSheet>
  );
}

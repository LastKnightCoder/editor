import { useState } from "react";
import { Check, Hash, Tag, X } from "lucide-react";
import { Popover, Tooltip, cn } from "@tau/ui";
import type { TagCount } from "@/utils/tags";
import { useProjectsI18n } from "@/features/projects/i18n";

interface ProjectTagFilterProps {
  tags: TagCount[];
  selected: string | null;
  onChange(tag: string | null): void;
  loading: boolean;
  error: unknown;
  onRetry(): void;
}

export function ProjectTagFilter({
  tags,
  selected,
  onChange,
  loading,
  error,
  onRetry,
}: ProjectTagFilterProps) {
  const { t, locale } = useProjectsI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = tags.filter(item => item.tag.toLowerCase().includes(needle));
  const pick = (tag: string | null) => {
    onChange(tag);
    setOpen(false);
    setQuery("");
  };

  return (
    <Tooltip content={t("tagFilter.label")} disabled={open}>
      <span className="inline-flex shrink-0">
        <Popover
          open={open}
          onOpenChange={next => {
            setOpen(next);
            if (!next) setQuery("");
          }}
          placement="bottom-start"
          arrow={false}
          className="w-[260px]"
          trigger={
            <button
              type="button"
              aria-label={t("tagFilter.label")}
              aria-pressed={selected !== null}
              className={cn(
                "hover:bg-hover flex size-[26px] shrink-0 cursor-pointer items-center justify-center rounded-[7px] transition-colors",
                selected !== null || open
                  ? "bg-selected text-accent-text"
                  : "text-ink-2 hover:text-ink-1"
              )}
            >
              <Tag className="size-4" strokeWidth={1.75} />
            </button>
          }
        >
          <div className="p-2">
            <label className="border-line-1 rounded-tau-sm mb-1.5 flex h-8 items-center gap-2 border px-2.5">
              <Hash className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
              <input
                data-autofocus
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder={t("tagFilter.search")}
                aria-label={t("tagFilter.search")}
                className="text-tau-meta placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
              />
            </label>
            <button
              type="button"
              aria-pressed={selected === null}
              onClick={() => pick(null)}
              className="text-tau-meta text-ink-2 hover:bg-hover mb-1 flex h-8 w-full cursor-pointer items-center rounded-[8px] px-2 text-left"
            >
              {t("tagFilter.all")}
            </button>
            <div className="max-h-[240px] space-y-0.5 overflow-y-auto">
              {error ? (
                <button type="button" onClick={onRetry} className="text-tau-meta text-ink-2 p-2">
                  {t("tree.loadFailed")} · {t("tree.retry")}
                </button>
              ) : loading ? (
                <p className="text-tau-meta text-ink-3 p-2">{t("tagFilter.loading")}</p>
              ) : filtered.length === 0 ? (
                <p className="text-tau-meta text-ink-3 p-2">
                  {t(tags.length === 0 ? "tagFilter.empty" : "tagFilter.noMatch")}
                </p>
              ) : (
                filtered.map(item => (
                  <button
                    key={item.tag}
                    type="button"
                    aria-pressed={selected === item.tag}
                    onClick={() => pick(selected === item.tag ? null : item.tag)}
                    className={cn(
                      "text-tau-meta flex h-8 w-full cursor-pointer items-center gap-2 rounded-[8px] px-2 text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]",
                      selected === item.tag
                        ? "bg-accent-soft text-accent-text"
                        : "text-ink-1 hover:bg-hover"
                    )}
                  >
                    <Check
                      className={cn("size-3.5 shrink-0", selected !== item.tag && "invisible")}
                    />
                    <span className="min-w-0 flex-1 truncate">{item.tag}</span>
                    <span className="text-ink-3 tabular-nums">
                      {item.count.toLocaleString(locale)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </Popover>
      </span>
    </Tooltip>
  );
}

export function ActiveProjectTagFilter({ tag, onClear }: { tag: string; onClear(): void }) {
  const { t } = useProjectsI18n();
  return (
    <div className="flex flex-none px-2 pb-2">
      <button
        type="button"
        aria-label={t("tagFilter.clear", { tag })}
        onClick={onClear}
        className="bg-accent-soft text-accent-text text-tau-meta inline-flex max-w-full cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
      >
        <span className="truncate">#{tag}</span>
        <X className="size-3 shrink-0" strokeWidth={2} />
      </button>
    </div>
  );
}

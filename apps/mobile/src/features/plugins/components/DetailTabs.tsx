import { pluginTranslator, usePluginI18n } from "../i18n";
import { cn } from "@tau/ui";
const t = pluginTranslator.t;

/** 详情页分段标签：文字 + 下划线，滚动时吸顶；面板由调用方以 `${idPrefix}-panel-${key}` 标识。 */
export function DetailTabs<Key extends string>({
  idPrefix,
  items,
  value,
  onChange,
}: {
  idPrefix: string;
  items: readonly { key: Key; label: string; dot?: boolean }[];
  value: Key;
  onChange: (key: Key) => void;
}) {
  usePluginI18n();
  return (
    <div
      role="tablist"
      aria-label={t("detail.title")}
      className="bg-page border-line-1 sticky top-0 z-10 flex shrink-0 gap-6 overflow-x-auto border-b px-5"
    >
      {items.map(item => {
        const active = item.key === value;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${item.key}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel-${item.key}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.key)}
            className={cn(
              "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap py-2.5 text-[14px] transition-colors",
              active ? "text-ink-1 font-bold" : "text-ink-3 font-medium"
            )}
          >
            <span>{item.label}</span>
            {item.dot && <span aria-hidden className="bg-accent size-1.5 rounded-full" />}
            {active && (
              <span
                aria-hidden
                className="bg-accent absolute inset-x-0 bottom-0 h-[2.5px] rounded-full"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}

import React, { useState } from "react";
import { ArrowUpRight, Plus, X } from "lucide-react";
import { Popover, cn } from "@tau/ui";
import type { CellValue, ColumnDef } from "@tau/database";
import { useContentLinkHost } from "../../ContentLinkHostContext";
import { useSharedDatabaseI18n } from "../../i18n";
import { CONTENT_LINK_KIND_ICON, contentLinkKindLabel } from "./kindMeta";
import { contentLinkKey, normalizeContentLinkItems } from "./model";
import type { ContentLinkColumnConfig } from "./types";
import { ContentLinkPicker } from "./ContentLinkPicker";

const COLLAPSED_LIMIT = 8;

/** 行详情里的关联内容列表：与 RelationDetail 保持一致，点击直达原内容页面 */
const DetailRenderer: React.FC<{
  value: CellValue;
  column: ColumnDef;
  theme: "light" | "dark";
  readonly: boolean;
  onCellValueChange: (value: CellValue) => void;
}> = ({ value, column, readonly, onCellValueChange }) => {
  const { t } = useSharedDatabaseI18n();
  const host = useContentLinkHost();
  const [expanded, setExpanded] = useState(false);
  const [picking, setPicking] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const items = normalizeContentLinkItems(value);
  const shown = expanded ? items : items.slice(0, COLLAPSED_LIMIT);

  return (
    <div className="ring-line-1 my-1 flex w-full flex-col overflow-hidden rounded-lg ring-1 ring-inset">
      {shown.map(item => {
        const key = contentLinkKey(item);
        const entry = host?.resolved.get(key);
        const missing = Boolean(entry?.missing);
        const Icon = CONTENT_LINK_KIND_ICON[item.kind];
        const title = missing
          ? item.title
            ? t("contentLink.deletedSuffix", { title: item.title })
            : t("contentLink.deleted")
          : entry?.title || item.title || t("contentLink.deleted");
        const meta = entry?.meta || contentLinkKindLabel(t, item.kind);
        const clickable = Boolean(host && !missing);

        return (
          <div
            key={key}
            role={clickable ? "button" : undefined}
            tabIndex={clickable ? 0 : undefined}
            className={cn(
              "group/link border-line-2 flex h-9 items-center gap-2 border-t pr-1.5 pl-3 first:border-t-0",
              clickable && "hover:bg-hover cursor-pointer"
            )}
            onClick={clickable ? () => void host?.open(item) : undefined}
            onKeyDown={
              clickable
                ? event => {
                    if (event.key === "Enter") void host?.open(item);
                  }
                : undefined
            }
          >
            <Icon
              className={cn("text-ink-3 size-3.5 flex-none", missing && "opacity-60")}
              strokeWidth={1.75}
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate",
                missing ? "text-ink-3 line-through" : "text-ink-1"
              )}
            >
              {title}
            </span>
            <span className="text-ink-3 max-w-[35%] flex-none truncate text-[12px]">{meta}</span>
            {clickable && (
              <ArrowUpRight className="text-ink-3 size-3.5 flex-none opacity-0 transition-opacity group-hover/link:opacity-100" />
            )}
            {!readonly && (
              <button
                type="button"
                aria-label={t("contentLink.remove")}
                className="text-ink-3 hover:text-ink-1 hover:bg-press grid size-6 flex-none cursor-pointer place-items-center rounded-md opacity-0 group-hover/link:opacity-100"
                onClick={event => {
                  event.stopPropagation();
                  onCellValueChange(items.filter(it => contentLinkKey(it) !== key));
                }}
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        );
      })}

      {items.length > COLLAPSED_LIMIT && !expanded && (
        <button
          type="button"
          className="text-ink-3 hover:text-ink-1 text-tau-sm border-line-2 h-8 cursor-pointer border-t px-3 text-left"
          onClick={() => setExpanded(true)}
        >
          {t("contentLink.detail.more", { count: items.length - COLLAPSED_LIMIT })}
        </button>
      )}

      {!readonly && (
        <>
          <button
            ref={setAnchor}
            type="button"
            className="text-ink-3 hover:text-ink-1 hover:bg-hover text-tau-sm border-line-2 flex h-8 cursor-pointer items-center gap-1.5 px-3 text-left [&:not(:first-child)]:border-t"
            onClick={() => setPicking(true)}
          >
            <Plus className="size-3.5" />
            {t("contentLink.detail.add")}
          </button>
          <Popover
            anchor={anchor}
            placement="bottom-start"
            open={picking}
            onOpenChange={setPicking}
            arrow={false}
            className="w-auto p-0"
          >
            <ContentLinkPicker
              column={column as ColumnDef<ContentLinkColumnConfig>}
              value={items}
              onChange={onCellValueChange}
              onClose={() => setPicking(false)}
            />
          </Popover>
        </>
      )}
    </div>
  );
};

export default DetailRenderer;

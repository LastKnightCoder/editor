import React, { memo } from "react";
import type { CellValue, ColumnDef } from "@tau/database";
import { useContentLinkHost } from "../../ContentLinkHostContext";
import { useSharedDatabaseI18n } from "../../i18n";
import { ContentLinkChip } from "./ContentLinkChip";
import { contentLinkKey, normalizeContentLinkItems } from "./model";

/** 单元格内最多直接展示的胶囊数，其余以 +N 收纳，完整列表在选择器和行详情查看 */
const MAX_VISIBLE_CHIPS = 3;

const Renderer: React.FC<{
  value: CellValue;
  column: ColumnDef;
  readonly?: boolean;
  onCellValueChange?: (newValue: CellValue) => void;
}> = memo(({ value, readonly, onCellValueChange }) => {
  const { t } = useSharedDatabaseI18n();
  const host = useContentLinkHost();
  const items = normalizeContentLinkItems(value);
  if (items.length === 0) return null;

  const visible = items.slice(0, MAX_VISIBLE_CHIPS);
  const overflow = items.length - visible.length;

  return (
    <div className="flex h-full w-full items-center gap-1 overflow-hidden px-2">
      {visible.map(item => {
        const key = contentLinkKey(item);
        const entry = host?.resolved.get(key);
        const missing = Boolean(entry?.missing);
        const displayTitle = missing
          ? item.title
            ? t("contentLink.deletedSuffix", { title: item.title })
            : t("contentLink.deleted")
          : entry?.title || item.title || t("contentLink.deleted");
        return (
          <ContentLinkChip
            key={key}
            kind={item.kind}
            title={displayTitle}
            missing={missing}
            onOpen={!missing && host ? () => void host.open(item) : undefined}
            onRemove={
              missing && !readonly && onCellValueChange
                ? () => onCellValueChange(items.filter(it => contentLinkKey(it) !== key))
                : undefined
            }
            removeLabel={t("contentLink.remove")}
          />
        );
      })}
      {overflow > 0 && (
        <span className="text-ink-3 flex-none px-0.5 font-mono text-[11.5px]">+{overflow}</span>
      )}
    </div>
  );
});
Renderer.displayName = "ContentLinkRenderer";

export default Renderer;

import React, { memo } from "react";
import type { CellValue, ColumnDef } from "../../types";
import { relationIdsOf } from "../../core/relations";
import { useRelationContext } from "../../RelationHostContext";
import { useDatabaseI18n } from "../../i18n";
import { RelationChip } from "./RelationChip";
import { useRelationTarget } from "./useRelationTarget";

const Renderer: React.FC<{ value: CellValue; column: ColumnDef }> = memo(({ value, column }) => {
  const { t } = useDatabaseI18n();
  const { host } = useRelationContext();
  const target = useRelationTarget(column);
  const ids = relationIdsOf(value);
  if (target.missing)
    return (
      <div className="text-ink-3 text-tau-sm flex h-full items-center px-2">
        {ids.length ? t("relation.missingCount", { count: ids.length }) : ""}
      </div>
    );
  const rows = ids.flatMap(id => {
    const row = target.rowById.get(id);
    return row ? [row] : [];
  });
  const open = host?.openRow && target.targetId !== undefined ? host.openRow : undefined;
  return (
    <div className="flex h-full w-full items-center gap-1 overflow-hidden px-2">
      {rows.map(row => (
        <RelationChip
          key={row.id}
          title={target.titleOf(row) || t("common.unnamed")}
          onOpen={open ? () => open(target.targetId!, row.id) : undefined}
        />
      ))}
    </div>
  );
});
Renderer.displayName = "RelationRenderer";

export default Renderer;

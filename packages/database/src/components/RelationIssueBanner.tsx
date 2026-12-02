import { TriangleAlert } from "lucide-react";
import { Button } from "@tau/ui";
import { RELATION_TYPE, relationConfigOf } from "../core/relations";
import useDatabaseStore from "../hooks/useDatabaseStore";
import { useDatabaseI18n } from "../i18n";

/** 关联的数据库已删除时，在视图上方说明是哪一列，并给出删除此列 */
const RelationIssueBanner = ({ readonly }: { readonly: boolean }) => {
  const { t } = useDatabaseI18n();
  const broken = useDatabaseStore(state =>
    state.columns.filter(column => {
      const id = relationConfigOf(column).targetTableId;
      return (
        column.type === RELATION_TYPE && typeof id === "number" && state.related.missing.has(id)
      );
    })
  );
  const deleteColumn = useDatabaseStore(state => state.deleteColumn);
  if (!broken.length) return null;
  return (
    <div className="flex flex-col gap-1.5 pt-2">
      {broken.map(column => (
        <div
          key={column.id}
          className="bg-warn-soft text-warn text-tau-sm flex items-center gap-2 rounded-lg px-3 py-2"
        >
          <TriangleAlert className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{t("relation.banner", { column: column.title })}</span>
          {!readonly && (
            <Button variant="secondary" size="sm" onClick={() => deleteColumn(column.id)}>
              {t("relation.deleteColumn")}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
};

export default RelationIssueBanner;

import { useState } from "react";
import { X } from "lucide-react";
import { Button, IconButton } from "@tau/ui";
import useDatabaseStore from "../hooks/useDatabaseStore";
import { useDatabaseI18n } from "../i18n";

/**
 * 导入完成后的结果：新增、更新与没能转换的个数；可以只看有问题的行（会话筛选，不存进视图），
 * 或撤销整次导入。离开页面或关掉后消失。
 */
const ImportResultBanner = ({ readonly }: { readonly: boolean }) => {
  const { t } = useDatabaseI18n();
  const result = useDatabaseStore(state => state.importResult);
  const setClipboardState = useDatabaseStore(state => state.setClipboardState);
  const revertImport = useDatabaseStore(state => state.revertImport);
  const setQuery = useDatabaseStore(state => state.setQuery);
  const [onlyIssues, setOnlyIssues] = useState(false);
  if (!result || result.reverted) return null;
  const issueRows = [...new Set(result.invalid.map(cell => cell.rowId))];
  const close = () => {
    if (onlyIssues) setQuery({ searchResults: null });
    setOnlyIssues(false);
    setClipboardState({ importResult: null });
  };
  return (
    <div className="pt-2">
      <div className="bg-tag-1-soft text-tag-1 text-tau-sm flex items-center gap-2 rounded-lg py-1.5 pr-1.5 pl-3">
        <span>✓</span>
        <span className="text-ink-1 min-w-0 flex-1">
          {t("import.result.summary", {
            total: result.inserted + result.updated,
            inserted: result.inserted,
            updated: result.updated,
          })}
          {result.skippedRows > 0 && t("import.result.skippedRows", { count: result.skippedRows })}
          {result.invalid.length > 0 &&
            t("import.result.invalid", { count: result.invalid.length })}
        </span>
        {issueRows.length > 0 && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setQuery({ searchResults: onlyIssues ? null : issueRows });
              setOnlyIssues(value => !value);
            }}
          >
            {onlyIssues ? t("import.result.showAll") : t("import.result.onlyIssues")}
          </Button>
        )}
        {!readonly && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (onlyIssues) setQuery({ searchResults: null });
              revertImport(result.undo);
              setClipboardState({ importResult: { ...result, reverted: true } });
            }}
          >
            {t("import.result.revert")}
          </Button>
        )}
        <IconButton aria-label={t("common.close")} className="size-7" onClick={close}>
          <X className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
};

export default ImportResultBanner;

/**
 * 导入与导出 —— 迁入 / 迁出的启动台与导入记录：按钮关闭设置后打开对应浮层，本页不承载流程。
 * 导入记录按当前数据库列出，详情里查看提醒或整批撤销。
 */

import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { SettingRow, Button } from "@tau/ui";
import { useSettingsStore } from "@/app/settingsStore";
import { useTransferStore } from "@/app/transferStore";
import useSettingStore from "@/stores/useSettingStore";
import { useImportHistoryStore, type ImportRecord } from "@/stores/useImportHistoryStore";
import {
  ImportRecordDialog,
  recordIssueCount,
  recordTitle,
} from "@/features/transfer/import/ImportRecordDialog";
import { useImportText, type ImportText } from "@/features/transfer/import/useImportText";
import { SettingsGroup } from "../components/SettingsGroup";

const recordMeta = (record: ImportRecord, text: ImportText) => {
  const { t, count, docs, locale } = text;
  const issues = recordIssueCount(record);
  return [
    new Date(record.at).toLocaleString(locale, {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
    docs(record.docCount, record.target === "card" ? "card" : "article"),
    record.assetCount ? count("count.assets", record.assetCount) : "",
    record.stopped ? t(record.stopped === "canceled" ? "history.stopped" : "history.failed") : "",
    issues ? count("history.issues", issues) : "",
    record.undoRemaining ? t("history.undoIncomplete") : "",
  ]
    .filter(Boolean)
    .join(" · ");
};

export function TransferSection() {
  const text = useImportText();
  const { t } = text;
  const database = useSettingStore(s => s.setting.database.active);
  const records = useImportHistoryStore(s => s.records).filter(r => r.database === database);
  const [viewing, setViewing] = useState<string | null>(null);

  const leaveTo = (open: () => void) => {
    useSettingsStore.getState().closeSettings();
    open();
  };

  return (
    <>
      <SettingsGroup title={t("settings.import")}>
        <SettingRow title={t("settings.importNotes")} description={t("settings.importNotesHint")}>
          <Button
            variant="secondary"
            size="sm"
            icon={ArrowRight}
            onClick={() => leaveTo(() => useTransferStore.getState().openImportWizard())}
          >
            {t("settings.source")}
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.export")} description={t("settings.exportHint")}>
        <SettingRow title={t("settings.markdownZip")} description={t("settings.markdownZipHint")}>
          <Button
            variant="secondary"
            size="sm"
            icon={ArrowRight}
            onClick={() => leaveTo(() => useTransferStore.getState().openMarkdownExport())}
          >
            {t("settings.scope")}
          </Button>
        </SettingRow>
        <SettingRow title={t("settings.pdfEpub")} description={t("settings.pdfEpubHint")} />
        <SettingRow title={t("settings.single")} description={t("settings.singleHint")} />
      </SettingsGroup>

      {records.length > 0 && (
        <SettingsGroup title={t("history.title")} description={t("history.hint")}>
          {records.map(record => (
            <SettingRow
              key={record.id}
              title={recordTitle(record, text)}
              description={recordMeta(record, text)}
            >
              <Button variant="ghost" size="sm" onClick={() => setViewing(record.id)}>
                {t("common.details")}
              </Button>
            </SettingRow>
          ))}
        </SettingsGroup>
      )}

      {viewing && <ImportRecordDialog recordId={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

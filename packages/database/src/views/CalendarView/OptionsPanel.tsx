import React, { memo } from "react";
import { Radio, RadioGroup } from "@tau/ui";
import ColumnDropdown from "../../ColumnDropdown";
import type { CalendarViewConfig, CalendarViewMode } from "../../types";
import type { ViewOptionsPanelProps } from "../types";
import { useDatabaseI18n } from "../../i18n";

/** 日历视图的专属配置区块：日期列、显示粒度（月/周）与周起始日（受控，viewOptions.calendar） */
const CalendarOptionsPanel: React.FC<ViewOptionsPanelProps<CalendarViewConfig>> = memo(
  ({ options, onChange, columns, pluginManager }) => {
    const { t } = useDatabaseI18n();
    const dateColumnId = options?.dateColumnId ?? "";
    const mode: CalendarViewMode = options?.mode ?? "month";
    const weekStartsOn: 0 | 1 = options?.weekStartsOn ?? 1;
    const dateColumns = columns.filter(col => pluginManager.hasCapability(col.type, "date"));

    const patch = (next: Partial<CalendarViewConfig>) => {
      onChange({
        ...options,
        ...next,
      });
    };

    return (
      <>
        <ColumnDropdown
          columns={dateColumns}
          selectedId={dateColumnId}
          onSelect={nextDateColumnId => patch({ dateColumnId: nextDateColumnId })}
          placeholder={
            dateColumns.length === 0
              ? t("calendar.dateColumnEmpty")
              : t("calendar.dateColumnPlaceholder")
          }
          disabled={dateColumns.length === 0}
          allowClear
          label={t("view.required.calendar.columnLabel")}
        />
        {dateColumns.length === 0 && (
          <div className="text-tau-sm text-ink-3">{t("calendar.dateColumnHint")}</div>
        )}

        <RadioGroup
          label={t("calendar.mode.label")}
          value={mode}
          onValueChange={value => patch({ mode: value as CalendarViewMode })}
          orientation="horizontal"
        >
          <Radio value="month" label={t("calendar.mode.monthFull")} />
          <Radio value="week" label={t("calendar.mode.weekFull")} />
        </RadioGroup>

        <RadioGroup
          label={t("calendar.weekStartsOn.label")}
          value={String(weekStartsOn)}
          onValueChange={value => patch({ weekStartsOn: value === "0" ? 0 : 1 })}
          orientation="horizontal"
        >
          <Radio value="1" label={t("calendar.weekStartsOn.monday")} />
          <Radio value="0" label={t("calendar.weekStartsOn.sunday")} />
        </RadioGroup>
      </>
    );
  }
);

CalendarOptionsPanel.displayName = "CalendarOptionsPanel";

export default CalendarOptionsPanel;

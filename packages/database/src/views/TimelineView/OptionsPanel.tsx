import React, { memo } from "react";
import { Radio, RadioGroup } from "@tau/ui";
import ColumnDropdown from "../../ColumnDropdown";
import type { TimelineViewConfig, TimelineZoom } from "../../types";
import type { ViewOptionsPanelProps } from "../types";
import { useDatabaseI18n } from "../../i18n";

import { isTimelineDateColumn } from "./model";

/** 时间轴视图专属配置：开始日期列、可选结束日期列、配色列与默认刻度 */
const TimelineOptionsPanel: React.FC<ViewOptionsPanelProps<TimelineViewConfig>> = memo(
  ({ options, onChange, columns, pluginManager }) => {
    const { t } = useDatabaseI18n();
    const dateColumns = columns.filter(col => isTimelineDateColumn(col, pluginManager));
    const colorColumns = columns.filter(col =>
      pluginManager.hasCapability(col.type, "singleOption")
    );

    const startDateColumnId =
      dateColumns.find(col => col.id === options?.startDateColumnId)?.id ??
      dateColumns[0]?.id ??
      "";
    const endDateColumnId =
      dateColumns.find(col => col.id === options?.endDateColumnId && col.id !== startDateColumnId)
        ?.id ?? "";
    const colorColumnId = options?.colorColumnId ?? "";
    const zoom: TimelineZoom = options?.zoom ?? "day";

    const patch = (next: Partial<TimelineViewConfig>) => {
      onChange({
        ...options,
        ...next,
      });
    };

    return (
      <>
        <ColumnDropdown
          columns={dateColumns}
          selectedId={startDateColumnId}
          onSelect={nextId =>
            patch({
              startDateColumnId: nextId || undefined,
              endDateColumnId:
                endDateColumnId === nextId ? undefined : endDateColumnId || undefined,
            })
          }
          placeholder={
            dateColumns.length === 0
              ? t("calendar.dateColumnEmpty")
              : t("timeline.startColumnPlaceholder")
          }
          disabled={dateColumns.length === 0}
          allowClear
          label={t("timeline.startColumnLabel")}
        />

        <ColumnDropdown
          columns={dateColumns.filter(col => col.id !== startDateColumnId)}
          selectedId={endDateColumnId}
          onSelect={nextId => patch({ endDateColumnId: nextId || undefined })}
          placeholder={t("timeline.endColumnPlaceholder")}
          disabled={dateColumns.length < 2}
          allowClear
          label={t("timeline.endColumnLabel")}
        />

        <ColumnDropdown
          columns={colorColumns}
          selectedId={colorColumnId}
          onSelect={nextId => patch({ colorColumnId: nextId || undefined })}
          placeholder={t("timeline.colorColumnPlaceholder")}
          disabled={colorColumns.length === 0}
          allowClear
          label={t("timeline.colorColumnLabel")}
        />

        <RadioGroup
          label={t("timeline.zoom.label")}
          value={zoom}
          onValueChange={value => patch({ zoom: value as TimelineZoom })}
          orientation="horizontal"
        >
          <Radio value="day" label={t("timeline.zoom.day")} />
          <Radio value="week" label={t("timeline.zoom.week")} />
          <Radio value="month" label={t("timeline.zoom.month")} />
          <Radio value="quarter" label={t("timeline.zoom.quarter")} />
        </RadioGroup>
      </>
    );
  }
);

TimelineOptionsPanel.displayName = "TimelineOptionsPanel";

export default TimelineOptionsPanel;

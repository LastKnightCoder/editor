import React, { useContext, useEffect, useState } from "react";
import type { ColumnCellValue, ColumnDef } from "../../../types";
import PluginManager from "../../../PluginManager";
import { Button, Dialog, DialogBody, Input, Select } from "@tau/ui";
import { useDatabaseStore } from "../../../hooks";
import { useDatabaseI18n, pluginDisplayName } from "../../../i18n";
import { RelationContext } from "../../../RelationHostContext";
import { LOOKUP_TYPE, RELATION_TYPE } from "../../../core/relations";

interface ColumnEditModalProps {
  open: boolean;
  column: ColumnDef | null;
  onCancel: () => void;
  /** cellValues：配置面板要求随保存一起改的本列单元格值 */
  onSave: (column: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => void;
  theme: "light" | "dark";
  pluginManager: PluginManager;
}

const labelClass = "text-tau-meta font-medium text-ink-2";

const ColumnEditModal: React.FC<ColumnEditModalProps> = ({
  open,
  column,
  onCancel,
  onSave,
  pluginManager,
}) => {
  const { t } = useDatabaseI18n();
  const [title, setTitle] = useState("列名");
  const [type, setType] = useState("text");
  const [width, setWidth] = useState(200);
  const [draftConfig, setDraftConfig] = useState<unknown>(undefined);
  const [titleError, setTitleError] = useState("");
  const [configError, setConfigError] = useState<string | null>(null);
  const { columns, rows } = useDatabaseStore(state => ({
    columns: state.columns,
    rows: state.rows,
  }));

  const relationHost = useContext(RelationContext)?.host ?? null;
  const [titleTouched, setTitleTouched] = useState(false);
  const hasRelation = columns.some(item => item.type === RELATION_TYPE && item.id !== column?.id);
  // 关联需要宿主读取其他表：没有宿主的实例不提供关联与引用；引用要先有关联列
  const plugins = pluginManager
    .getAllPlugins()
    .filter(
      plugin =>
        relationHost ||
        (plugin.type !== RELATION_TYPE && plugin.type !== LOOKUP_TYPE) ||
        plugin.type === column?.type
    );
  const pluginOptions = plugins.map(plugin => ({
    label: pluginDisplayName(t, plugin.type, plugin.name),
    value: plugin.type,
    disabled: plugin.type === LOOKUP_TYPE && !hasRelation && column?.type !== LOOKUP_TYPE,
  }));

  const plugin = pluginManager.getPlugin(type);
  const ConfigPanel = plugin?.ConfigPanel;

  useEffect(() => {
    if (open) {
      if (column) {
        setTitle(column.title);
        setType(column.type);
        setWidth(column.width ?? 200);
        setDraftConfig(column.config);
      } else {
        setTitle("列名");
        setType("text");
        setWidth(200);
        setDraftConfig(undefined);
      }
      setTitleError("");
      setConfigError(null);
      setTitleTouched(false);
    }
  }, [open, column?.id]);

  /** 配置面板按选择给出的列名：只在新建且用户没改过列名时采用 */
  const suggestTitle = (suggested: string) => {
    if (!column && !titleTouched && suggested.trim()) setTitle(suggested);
  };

  /** 切换类型时草稿配置回原列配置（切回原类型）或清空（换成其它类型） */
  const handleTypeChange = (next: string) => {
    setType(next);
    setDraftConfig(next === column?.type ? column.config : undefined);
  };

  const handleOk = () => {
    if (!title.trim()) {
      setTitleError(t("table.columnModal.titleRequired"));
      return;
    }

    const rawWidth = typeof width === "number" ? width : Number(width);
    const normalizedWidth = Math.max(50, Math.min(500, Number.isFinite(rawWidth) ? rawWidth : 200));

    let config = draftConfig;
    let cellValues: ColumnCellValue[] | undefined;
    if (plugin?.validateConfig) {
      const result = plugin.validateConfig(draftConfig, {
        column,
        columns,
        rows,
        pluginManager,
        t,
      });
      if (!result.ok) {
        setConfigError(result.message);
        return;
      }
      config = result.config;
      cellValues = result.cellValues;
    }

    const payload: Partial<ColumnDef> = {
      title,
      type,
      width: normalizedWidth,
      ...(ConfigPanel ? { config } : {}),
    };

    onSave(payload, cellValues);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) onCancel();
      }}
      title={column ? t("table.columnModal.editTitle") : t("table.columnModal.createTitle")}
      width={ConfigPanel?.dialogWidth ?? 400}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" onClick={handleOk}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4">
          {/* 列标题 */}
          <div className="flex flex-col gap-1.5">
            <span className={labelClass}>{t("table.columnModal.titleLabel")}</span>
            <Input
              value={title}
              onChange={e => {
                setTitle(e.target.value);
                setTitleTouched(true);
                if (e.target.value.trim()) setTitleError("");
              }}
              placeholder={t("table.columnModal.titlePlaceholder")}
              aria-invalid={titleError ? true : undefined}
            />
            {titleError && <p className="text-danger text-tau-sm">{titleError}</p>}
          </div>

          {/* 列类型 */}
          <div className="flex flex-col gap-1.5">
            <span className={labelClass}>{t("table.columnModal.typeLabel")}</span>
            <Select
              value={type}
              onValueChange={handleTypeChange}
              options={pluginOptions}
              className="w-full"
            />
          </div>

          {/* 列宽度 */}
          <div className="flex flex-col gap-1.5">
            <span className={labelClass}>{t("table.columnModal.widthLabel")}</span>
            <input
              type="number"
              min={50}
              max={500}
              value={width}
              onChange={e => setWidth(Number(e.target.value))}
              className="border-line-1 bg-surface text-ink-1 placeholder:text-ink-3 focus:border-accent rounded-tau-sm text-tau-body w-full [appearance:textfield] border px-3 py-2 outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              placeholder="200"
            />
          </div>

          {/* 字段配置：由字段插件声明，未声明的类型不显示也不改动 config */}
          {ConfigPanel && (
            <ConfigPanel
              config={draftConfig as never}
              onChange={setDraftConfig}
              column={column as never}
              columns={columns}
              rows={rows}
              pluginManager={pluginManager}
              title={title}
              error={configError}
              setError={setConfigError}
              onSuggestTitle={suggestTitle}
            />
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
};

export default ColumnEditModal;

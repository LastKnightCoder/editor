import React, { useContext, useEffect, useState } from "react";
import { useMemoizedFn } from "ahooks";
import type { ColumnCellValue, ColumnDef } from "../../../types";
import PluginManager from "../../../PluginManager";
import { Button, Dialog, DialogBody, Input, cn } from "@tau/ui";
import { useDatabaseStore } from "../../../hooks";
import { useDatabaseI18n, pluginDisplayName } from "../../../i18n";
import { RelationContext } from "../../../RelationHostContext";
import { LOOKUP_TYPE, RELATION_TYPE } from "../../../core/relations";
import { nextUniqueColumnTitle } from "../../../core/tableGroups";

interface ColumnEditModalProps {
  open: boolean;
  column: ColumnDef | null;
  /** 从内联建列切入完整弹窗时带入的初始列名与类型 */
  initialTitle?: string;
  initialType?: string;
  initialTitleTouched?: boolean;
  onCancel: () => void;
  onAfterClose?: () => void;
  /** cellValues：配置面板要求随保存一起改的本列单元格值 */
  onSave: (column: Partial<ColumnDef>, cellValues?: ColumnCellValue[]) => void;
  theme: "light" | "dark";
  pluginManager: PluginManager;
}

const labelClass = "text-tau-meta font-medium text-ink-2";

const ColumnEditModal: React.FC<ColumnEditModalProps> = ({
  open,
  column,
  initialTitle,
  initialType,
  initialTitleTouched,
  onCancel,
  onAfterClose,
  onSave,
  pluginManager,
}) => {
  const { t } = useDatabaseI18n();
  const [title, setTitle] = useState("");
  const [type, setType] = useState("text");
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

  const plugin = pluginManager.getPlugin(type);
  const ConfigPanel = plugin?.ConfigPanel;

  const resetDraft = useMemoizedFn(() => {
    if (open) {
      if (column) {
        setTitle(column.title);
        setType(column.type);
        setDraftConfig(column.config);
        setTitleTouched(false);
      } else {
        setTitle(initialTitle ?? "");
        setType(initialType ?? "text");
        setDraftConfig(undefined);
        setTitleTouched(initialTitleTouched ?? Boolean(initialTitle?.trim()));
      }
      setTitleError("");
      setConfigError(null);
    }
  });
  // 同一列的外部更新不覆盖正在编辑的草稿，只在新会话或切列时重置。
  useEffect(() => {
    resetDraft();
  }, [open, column?.id, initialTitle, initialType, initialTitleTouched, resetDraft]);

  /** 配置面板按选择给出的列名：只在新建且用户没改过列名时采用 */
  const suggestTitle = (suggested: string) => {
    if (!column && !titleTouched && suggested.trim())
      setTitle(nextUniqueColumnTitle(suggested, columns));
  };

  /** 切换类型时草稿配置回原列配置（切回原类型）或清空（换成其它类型） */
  const handleTypeChange = (next: string) => {
    if (next === type) return;
    setType(next);
    setDraftConfig(next === column?.type ? column.config : undefined);
    setConfigError(null);
    if (!column && !titleTouched) {
      const nextPlugin = pluginManager.getPlugin(next);
      if (nextPlugin)
        setTitle(nextUniqueColumnTitle(pluginDisplayName(t, next, nextPlugin.name), columns));
    }
  };

  const handleOk = () => {
    if (!title.trim()) {
      setTitleError(t("table.columnModal.titleRequired"));
      return;
    }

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
      title: title.trim(),
      type,
      ...(column?.width ? { width: column.width } : {}),
      ...(ConfigPanel ? { config } : {}),
    };

    onSave(payload, cellValues);
  };

  const dialogWidth = Math.max(ConfigPanel?.dialogWidth ?? 520, 520);

  return (
    <Dialog
      open={open}
      onAfterClose={onAfterClose}
      onOpenChange={next => {
        if (!next) onCancel();
      }}
      title={column ? t("table.columnModal.editTitle") : t("table.columnModal.createTitle")}
      width={dialogWidth}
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

          {/* 列类型网格：4 列可视化选择取代下拉 */}
          <div className="flex flex-col gap-1.5">
            <span className={labelClass}>{t("table.columnModal.typeLabel")}</span>
            <div
              className="grid grid-cols-4 gap-1.5"
              role="radiogroup"
              aria-label={t("table.columnModal.typeLabel")}
            >
              {plugins.map(item => {
                const Icon = item.Icon;
                const active = item.type === type;
                const disabled =
                  item.type === LOOKUP_TYPE && !hasRelation && column?.type !== LOOKUP_TYPE;
                return (
                  <button
                    key={item.type}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={disabled}
                    onClick={() => handleTypeChange(item.type)}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-left text-[12.5px] ring-inset transition-colors",
                      disabled
                        ? "text-ink-3 ring-line-1 cursor-not-allowed opacity-50 ring-1"
                        : active
                          ? "bg-accent-soft text-accent-text ring-accent cursor-pointer font-medium ring-[1.5px]"
                          : "text-ink-2 ring-line-1 hover:bg-hover hover:text-ink-1 cursor-pointer ring-1"
                    )}
                  >
                    {Icon && (
                      <span className="inline-flex shrink-0 items-center [&_svg]:size-3.5">
                        <Icon />
                      </span>
                    )}
                    <span className="truncate">{pluginDisplayName(t, item.type, item.name)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 字段配置：由字段插件声明，未声明的类型不显示也不改动 config */}
          {open && ConfigPanel && (
            <div className="border-line-1 border-t pt-3.5">
              <ConfigPanel
                key={column?.id ?? "new"}
                onSubmit={handleOk}
                config={draftConfig as never}
                onChange={setDraftConfig}
                column={column as never}
                columns={columns}
                rows={rows}
                pluginManager={pluginManager}
                title={title}
                onSuggestTitle={suggestTitle}
                error={configError}
                setError={setConfigError}
              />
            </div>
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
};

export default ColumnEditModal;

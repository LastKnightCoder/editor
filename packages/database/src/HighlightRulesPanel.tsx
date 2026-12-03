import { memo, useMemo } from "react";
import { v4 as uuidv4 } from "uuid";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { cn } from "@tau/ui";
import type {
  CellFilterDefinition,
  CellValue,
  ColumnDef,
  TableHighlightColor,
  TableHighlightRule,
  TableHighlightScope,
} from "./types";
import type PluginManager from "./PluginManager";
import SimpleDropdown from "./SimpleDropdown";
import ColumnIcon from "./ColumnIcon";
import { FilterValueEditor } from "./FilterPanel";
import { emptyRelated, type RelatedTables } from "./core/relations";
import { HIGHLIGHT_SWATCH_CLASS, TABLE_HIGHLIGHT_COLORS } from "./core/tableHighlight";
import { useDatabaseI18n } from "./i18n";

interface HighlightRulesPanelProps {
  columns: ColumnDef[];
  rules: TableHighlightRule[];
  pluginManager: PluginManager;
  related?: RelatedTables;
  onChange: (rules: TableHighlightRule[]) => void;
  theme: "light" | "dark";
}

const SCOPES: readonly TableHighlightScope[] = ["row", "cell"];

const HighlightRulesPanel: React.FC<HighlightRulesPanelProps> = memo(
  ({ columns, rules, pluginManager, related = emptyRelated, onChange, theme }) => {
    const { t } = useDatabaseI18n();

    const getDefinitions = (column: ColumnDef) =>
      pluginManager.getFilterDefinitions(column, { columns, related });

    const definitionLabel = (definition: CellFilterDefinition<unknown>) =>
      definition.labelKey ? t(definition.labelKey) : (definition.label ?? definition.operator);

    const filterableColumns = useMemo(
      () =>
        columns.filter(column =>
          pluginManager
            .getFilterDefinitions(column, { columns, related })
            .some(item => !item.hidden)
        ),
      [columns, pluginManager, related]
    );

    const updateRule = (
      ruleId: string,
      updater: (rule: TableHighlightRule) => TableHighlightRule
    ) => {
      onChange(rules.map(rule => (rule.id === ruleId ? updater(rule) : rule)));
    };

    const handleAddRule = () => {
      const column = filterableColumns[0];
      const definitions = column ? getDefinitions(column) : [];
      const firstDefinition = definitions.find(item => !item.hidden);
      const nextColor =
        TABLE_HIGHLIGHT_COLORS[rules.length % TABLE_HIGHLIGHT_COLORS.length] ?? "amber";

      const nextRule: TableHighlightRule = {
        id: uuidv4(),
        enabled: true,
        scope: "row",
        fieldId: column?.id ?? null,
        operator: firstDefinition?.operator ?? null,
        value:
          firstDefinition?.getInitialValue && column
            ? firstDefinition.getInitialValue(column)
            : null,
        color: nextColor,
      };
      onChange([...rules, nextRule]);
    };

    const handleRemoveRule = (ruleId: string) => {
      onChange(rules.filter(rule => rule.id !== ruleId));
    };

    const handleFieldChange = (ruleId: string, fieldId: string) => {
      const column = columns.find(col => col.id === fieldId);
      const firstDefinition = column
        ? getDefinitions(column).find(item => !item.hidden)
        : undefined;
      updateRule(ruleId, rule => ({
        ...rule,
        fieldId,
        operator: firstDefinition?.operator ?? null,
        value:
          firstDefinition?.getInitialValue && column
            ? firstDefinition.getInitialValue(column)
            : null,
      }));
    };

    const handleOperatorChange = (ruleId: string, operator: string) => {
      updateRule(ruleId, rule => {
        const column = columns.find(col => col.id === rule.fieldId);
        if (!column) return { ...rule, operator };
        const definitions = getDefinitions(column);
        const definition = definitions.find(item => item.operator === operator);
        const previousDefinition = definitions.find(item => item.operator === rule.operator);
        const editorChanged = previousDefinition?.ValueEditor !== definition?.ValueEditor;

        let nextValue: CellValue | null = rule.value ?? null;
        if (definition?.requiresValue !== true) {
          nextValue = null;
        } else if (
          (nextValue === null || nextValue === undefined || editorChanged) &&
          definition?.getInitialValue
        ) {
          nextValue = definition.getInitialValue(column);
        } else if (editorChanged) {
          nextValue = null;
        }
        return { ...rule, operator, value: nextValue };
      });
    };

    const handleColorChange = (ruleId: string, color: TableHighlightColor) => {
      updateRule(ruleId, rule => ({ ...rule, color }));
    };

    const handleScopeChange = (ruleId: string, scope: TableHighlightScope) => {
      updateRule(ruleId, rule => ({ ...rule, scope }));
    };

    const handleToggleEnabled = (ruleId: string) => {
      updateRule(ruleId, rule => ({ ...rule, enabled: !rule.enabled }));
    };

    return (
      <div className="text-ink-1 max-h-[520px] w-[520px] max-w-[calc(100vw-32px)] overflow-y-auto p-2.5">
        <div className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-2 px-1">
            <div className="flex flex-col gap-0.5">
              <span className="text-tau-meta text-ink-1 font-semibold">
                {t("table.highlight.title")}
              </span>
              <span className="text-tau-micro text-ink-3">{t("table.highlight.hint")}</span>
            </div>
            {rules.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-tau-micro text-ink-3 hover:text-danger ease-tau-out shrink-0 cursor-pointer rounded-[6px] px-1.5 py-0.5 transition-colors duration-[160ms]"
              >
                {t("table.highlight.clearAll")}
              </button>
            )}
          </div>

          {filterableColumns.length === 0 ? (
            <div className="text-tau-body text-ink-3 px-3 py-6 text-center">
              {t("filter.noFilterableFields")}
            </div>
          ) : rules.length === 0 ? (
            <div className="border-line-2 bg-page/60 rounded-tau-sm text-tau-meta text-ink-3 border border-dashed px-3 py-5 text-center leading-relaxed">
              {t("table.highlight.empty")}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {rules.map(rule => {
                const column = columns.find(col => col.id === rule.fieldId) ?? null;
                const definitions = column ? getDefinitions(column) : [];
                const activeDefinition = definitions.find(
                  definition => definition.operator === rule.operator
                );
                const requiresValue = activeDefinition?.requiresValue;

                return (
                  <div
                    key={rule.id}
                    className={cn(
                      "border-line-2 bg-page/60 rounded-tau-md group/rule flex flex-col gap-1.5 border px-2 py-2 transition-opacity",
                      !rule.enabled && "opacity-55"
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        aria-label={t("table.highlight.toggleRule")}
                        onClick={() => handleToggleEnabled(rule.id)}
                        className={cn(
                          "ease-tau-out grid size-4 shrink-0 cursor-pointer place-items-center rounded-[4px] border transition-colors duration-[160ms]",
                          rule.enabled
                            ? "border-accent bg-accent text-ink-inverse"
                            : "border-line-1 bg-surface text-transparent"
                        )}
                      >
                        <Check className="size-3" strokeWidth={2.5} />
                      </button>

                      <div className="bg-hover flex rounded-[6px] p-0.5">
                        {SCOPES.map(scope => {
                          const selected = rule.scope === scope;
                          return (
                            <button
                              key={scope}
                              type="button"
                              onClick={() => handleScopeChange(rule.id, scope)}
                              className={cn(
                                "text-tau-micro ease-tau-out h-5 cursor-pointer rounded-[4px] px-2 transition-colors duration-[160ms]",
                                selected
                                  ? "bg-surface text-ink-1 shadow-card font-medium"
                                  : "text-ink-3 hover:text-ink-1"
                              )}
                            >
                              {t(`table.highlight.scope.${scope}` as const)}
                            </button>
                          );
                        })}
                      </div>

                      <div className="ml-auto flex items-center gap-1" role="radiogroup">
                        {TABLE_HIGHLIGHT_COLORS.map(color => {
                          const selected = rule.color === color;
                          const label = t(`table.highlight.color.${color}` as const);
                          return (
                            <button
                              key={color}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              aria-label={label}
                              title={label}
                              onClick={() => handleColorChange(rule.id, color)}
                              className={cn(
                                "ease-tau-out hover:border-ink-3 size-[18px] cursor-pointer rounded-full border transition-colors duration-[160ms]",
                                HIGHLIGHT_SWATCH_CLASS[color],
                                selected && "ring-ink-1 ring-1 ring-offset-1 ring-offset-surface"
                              )}
                            />
                          );
                        })}
                      </div>

                      <button
                        type="button"
                        aria-label={t("table.highlight.removeRule")}
                        onClick={() => handleRemoveRule(rule.id)}
                        className="text-ink-3 hover:bg-danger-soft hover:text-danger ease-tau-out grid size-6 shrink-0 cursor-pointer place-items-center rounded-[6px] transition-colors duration-[160ms]"
                      >
                        <X className="size-3.5" strokeWidth={2.1} />
                      </button>
                    </div>

                    <div className="flex min-h-8 items-center gap-1">
                      <SimpleDropdown
                        items={filterableColumns.map(col => ({
                          key: col.id,
                          label: (
                            <div className="flex items-center gap-2">
                              <ColumnIcon type={col.type} pluginManager={pluginManager} />
                              <span>{col.title}</span>
                            </div>
                          ),
                        }))}
                        onSelect={fieldId => handleFieldChange(rule.id, fieldId)}
                        className="min-w-0 flex-1"
                      >
                        <div className="bg-surface border-line-2 text-ink-1 hover:bg-surface-hover text-tau-sm flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-[7px] border px-2 transition-colors">
                          {column ? (
                            <ColumnIcon type={column.type} pluginManager={pluginManager} />
                          ) : (
                            <span className="text-ink-3">{t("filter.selectField")}</span>
                          )}
                          {column && <span className="truncate">{column.title}</span>}
                          <ChevronDown
                            className="text-ink-3 ml-auto size-3 shrink-0 opacity-60"
                            strokeWidth={2.25}
                          />
                        </div>
                      </SimpleDropdown>

                      <SimpleDropdown
                        items={definitions
                          .filter(def => !def.hidden)
                          .map(def => ({
                            key: def.operator,
                            label: definitionLabel(def),
                          }))}
                        onSelect={operator => handleOperatorChange(rule.id, operator)}
                      >
                        <div className="bg-surface border-line-2 text-ink-2 hover:bg-surface-hover text-tau-sm flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border px-2 whitespace-nowrap transition-colors">
                          {activeDefinition
                            ? definitionLabel(activeDefinition)
                            : t("filter.operatorPlaceholder")}
                          <ChevronDown
                            className="text-ink-3 size-3 shrink-0 opacity-60"
                            strokeWidth={2.25}
                          />
                        </div>
                      </SimpleDropdown>

                      {column && requiresValue === true && (
                        <div className="min-w-0 flex-[1.35]">
                          <FilterValueEditor
                            key={`${rule.id}-${column.id}-${column.type}`}
                            column={column}
                            operator={rule.operator}
                            definition={activeDefinition}
                            value={rule.value ?? null}
                            onChange={value =>
                              updateRule(rule.id, current => ({ ...current, value }))
                            }
                            pluginManager={pluginManager}
                            theme={theme}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="px-0.5 pt-0.5">
            <button
              type="button"
              disabled={!filterableColumns.length}
              onClick={handleAddRule}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm text-tau-sm ease-tau-out flex cursor-pointer items-center gap-1 border-none bg-transparent px-2 py-1.5 transition-colors duration-[160ms] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="size-3.5" strokeWidth={2.1} />
              <span>{t("table.highlight.addRule")}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
);

HighlightRulesPanel.displayName = "HighlightRulesPanel";

export default HighlightRulesPanel;

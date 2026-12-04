import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { Popover, cn } from "@tau/ui";
import type PluginManager from "../../../PluginManager";
import type { CellPlugin, ColumnDef } from "../../../types";
import { RelationContext } from "../../../RelationHostContext";
import { LOOKUP_TYPE, RELATION_TYPE } from "../../../core/relations";
import { nextUniqueColumnTitle } from "../../../core/tableGroups";
import { pluginDisplayName, useDatabaseI18n } from "../../../i18n";

const MEDIA_TYPES = new Set(["rich-text", "image", "attachment"]);
/** 需要必填配置才能生效的类型：点击后带入已填列名切进列编辑弹窗 */
const CONFIG_REQUIRED_TYPES = new Set(["formula", RELATION_TYPE, LOOKUP_TYPE]);

export interface InlineColumnCreatorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: HTMLElement | null;
  columns: ColumnDef[];
  pluginManager: PluginManager;
  onQuickCreate: (payload: { title: string; type: string }) => void;
  onOpenFullModal: (initial: { title: string; type: string; titleTouched: boolean }) => void;
}

/** 表头内联建列浮层：简单类型 1 步直接建列，需配置的类型带入列名进入列编辑弹窗 */
const InlineColumnCreator: React.FC<InlineColumnCreatorProps> = ({
  open,
  onOpenChange,
  anchor,
  columns,
  pluginManager,
  onQuickCreate,
  onOpenFullModal,
}) => {
  const { t } = useDatabaseI18n();
  const relationHost = useContext(RelationContext)?.host ?? null;
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [selectedType, setSelectedType] = useState("text");

  const hasRelation = useMemo(() => columns.some(item => item.type === RELATION_TYPE), [columns]);

  const availablePlugins = useMemo(
    () =>
      pluginManager
        .getAllPlugins()
        .filter(
          plugin => relationHost || (plugin.type !== RELATION_TYPE && plugin.type !== LOOKUP_TYPE)
        ),
    [pluginManager, relationHost]
  );

  const sections = useMemo(() => {
    const common: CellPlugin<unknown>[] = [];
    const media: CellPlugin<unknown>[] = [];
    const computed: CellPlugin<unknown>[] = [];
    for (const plugin of availablePlugins) {
      if (plugin.category === "computed" || CONFIG_REQUIRED_TYPES.has(plugin.type))
        computed.push(plugin);
      else if (plugin.category === "media" || MEDIA_TYPES.has(plugin.type)) media.push(plugin);
      else common.push(plugin);
    }
    return [
      { id: "common", label: t("table.inlineColumn.groupCommon"), items: common },
      { id: "media", label: t("table.inlineColumn.groupMedia"), items: media },
      { id: "computed", label: t("table.inlineColumn.groupComputed"), items: computed },
    ].filter(section => section.items.length > 0);
  }, [availablePlugins, t]);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setSelectedType("text");
    queueMicrotask(() => inputRef.current?.focus());
  }, [open]);

  if (!open) return null;

  const pickType = (plugin: CellPlugin<unknown>) => {
    const disabled = plugin.type === LOOKUP_TYPE && !hasRelation;
    if (disabled) return;
    const displayName = pluginDisplayName(t, plugin.type, plugin.name);
    const resolvedTitle = title.trim() || nextUniqueColumnTitle(displayName, columns);
    if (CONFIG_REQUIRED_TYPES.has(plugin.type)) {
      onOpenChange(false);
      onOpenFullModal({
        title: resolvedTitle,
        type: plugin.type,
        titleTouched: Boolean(title.trim()),
      });
      return;
    }
    onQuickCreate({ title: resolvedTitle, type: plugin.type });
    onOpenChange(false);
  };

  const handleEnter = () => {
    const current = availablePlugins.find(p => p.type === selectedType) ?? availablePlugins[0];
    if (current) pickType(current);
  };

  return (
    <Popover
      anchor={anchor}
      open={open}
      onOpenChange={onOpenChange}
      placement="bottom-end"
      arrow={false}
      className="w-[320px] p-3"
    >
      <div onMouseDown={event => event.stopPropagation()}>
        <div className="bg-surface ring-accent mb-2.5 flex h-[34px] items-center rounded-lg px-2.5 ring-[1.5px] ring-inset">
          <input
            ref={inputRef}
            data-autofocus
            type="text"
            value={title}
            onChange={event => setTitle(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                handleEnter();
              }
            }}
            placeholder={t("table.inlineColumn.placeholder")}
            className="text-ink-1 placeholder:text-ink-3 h-full w-full bg-transparent text-[13px] outline-none"
          />
        </div>

        <div className="max-h-[300px] overflow-y-auto">
          {sections.map((section, idx) => (
            <div key={section.id} className={idx > 0 ? "mt-2" : undefined}>
              <div className="text-ink-3 mb-1 px-0.5 text-[11.5px]">{section.label}</div>
              <div className="grid grid-cols-2 gap-1">
                {section.items.map(plugin => {
                  const Icon = plugin.Icon;
                  const needsConfig = CONFIG_REQUIRED_TYPES.has(plugin.type);
                  const disabled = plugin.type === LOOKUP_TYPE && !hasRelation;
                  const active = plugin.type === selectedType;
                  return (
                    <button
                      key={plugin.type}
                      type="button"
                      disabled={disabled}
                      onMouseEnter={() => {
                        if (!disabled) setSelectedType(plugin.type);
                      }}
                      onClick={() => pickType(plugin)}
                      className={cn(
                        "flex h-[31px] items-center gap-1.5 rounded-[7px] px-2 text-left text-[12.5px] transition-colors",
                        disabled
                          ? "text-ink-3 cursor-not-allowed opacity-60"
                          : active
                            ? "bg-accent-soft text-accent-text cursor-pointer font-medium"
                            : "text-ink-1 hover:bg-hover cursor-pointer"
                      )}
                    >
                      {Icon && (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center [&_svg]:size-3.5",
                            active && !disabled ? "text-accent-text" : "text-ink-2"
                          )}
                        >
                          <Icon />
                        </span>
                      )}
                      <span className="truncate">
                        {pluginDisplayName(t, plugin.type, plugin.name)}
                      </span>
                      {needsConfig && (
                        <span className="text-ink-3 ml-auto shrink-0 text-[11px]">
                          {disabled
                            ? t("table.inlineColumn.needsRelation")
                            : t("table.inlineColumn.needsConfig")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="border-line-1 mt-2.5 flex items-center justify-between border-t pt-2">
          <button
            type="button"
            onClick={() => {
              const current =
                availablePlugins.find(p => p.type === selectedType) ?? availablePlugins[0];
              const fallbackName = current ? pluginDisplayName(t, current.type, current.name) : "";
              onOpenChange(false);
              onOpenFullModal({
                title: title.trim() || nextUniqueColumnTitle(fallbackName, columns),
                type: current?.type ?? "text",
                titleTouched: Boolean(title.trim()),
              });
            }}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[12px] transition-colors"
          >
            <SlidersHorizontal className="size-3.5" strokeWidth={1.75} />
            <span>{t("table.inlineColumn.moreConfig")}</span>
          </button>
          <span className="text-ink-3 inline-flex items-center gap-1 text-[11.5px]">
            <kbd className="text-ink-2 ring-line-1 rounded-[5px] px-1.5 font-mono text-[10.5px] ring-1 ring-inset">
              Enter
            </kbd>
            {t("table.inlineColumn.enterHint")}
          </span>
        </div>
      </div>
    </Popover>
  );
};

export default InlineColumnCreator;

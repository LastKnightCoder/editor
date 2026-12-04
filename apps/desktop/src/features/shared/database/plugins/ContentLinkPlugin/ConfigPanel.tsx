import React from "react";
import { Radio, RadioGroup, cn } from "@tau/ui";
import type { FieldConfigPanelProps } from "@tau/database";
import { useSharedDatabaseI18n } from "../../i18n";
import { CONTENT_LINK_KIND_ICON, contentLinkKindLabel } from "./kindMeta";
import { allowedKindsOf } from "./model";
import { CONTENT_LINK_KINDS, type ContentLinkColumnConfig, type ContentLinkKind } from "./types";

const labelClass = "text-tau-meta font-medium text-ink-2";

const ContentLinkConfigPanel: React.FC<FieldConfigPanelProps<ContentLinkColumnConfig>> = ({
  config,
  onChange,
}) => {
  const { t } = useSharedDatabaseI18n();
  const limit = config?.limit ?? "many";
  const selectedKinds = Array.isArray(config?.allowedKinds) ? config.allowedKinds : [];
  const isAll = selectedKinds.length === 0;

  const update = (patch: Partial<ContentLinkColumnConfig>) => {
    onChange({
      limit,
      ...(selectedKinds.length > 0 ? { allowedKinds: selectedKinds } : {}),
      ...patch,
    });
  };

  const toggleKind = (kind: ContentLinkKind) => {
    const exists = selectedKinds.includes(kind);
    const next = exists ? selectedKinds.filter(k => k !== kind) : [...selectedKinds, kind];
    // 全选或全不选均归一化为「全部内容」
    const normalized = next.length === CONTENT_LINK_KINDS.length ? [] : next;
    update({ allowedKinds: normalized.length > 0 ? normalized : undefined });
  };

  const activeKinds = allowedKindsOf(config);
  const kindsSummary = activeKinds.map(kind => contentLinkKindLabel(t, kind)).join("、");

  return (
    <div className="border-line-1 flex flex-col gap-4 border-t pt-4">
      <div className="flex flex-col gap-2">
        <span className={labelClass}>{t("contentLink.config.allowedKinds")}</span>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => update({ allowedKinds: undefined })}
            className={cn(
              "inline-flex h-[29px] cursor-pointer items-center rounded-lg px-2.5 text-[12.5px] transition-colors",
              isAll
                ? "bg-accent-soft text-accent-text font-medium"
                : "bg-surface text-ink-2 ring-line-1 hover:bg-hover hover:text-ink-1 ring-1 ring-inset"
            )}
          >
            {t("contentLink.allKinds")}
          </button>
          {CONTENT_LINK_KINDS.map(kind => {
            const Icon = CONTENT_LINK_KIND_ICON[kind];
            const active = selectedKinds.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                onClick={() => toggleKind(kind)}
                className={cn(
                  "inline-flex h-[29px] cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] transition-colors",
                  active
                    ? "bg-accent-soft text-accent-text font-medium"
                    : "bg-surface text-ink-2 ring-line-1 hover:bg-hover hover:text-ink-1 ring-1 ring-inset"
                )}
              >
                <Icon
                  className={cn("size-3.5", active ? "text-accent-text" : "text-ink-3")}
                  strokeWidth={1.75}
                />
                {contentLinkKindLabel(t, kind)}
              </button>
            );
          })}
        </div>
      </div>

      <RadioGroup<"many" | "one">
        label={<span className={labelClass}>{t("contentLink.config.limit")}</span>}
        value={limit}
        onValueChange={next => update({ limit: next })}
      >
        <Radio
          value="many"
          label={t("contentLink.config.many")}
          description={t("contentLink.config.manyHint")}
        />
        <Radio
          value="one"
          label={t("contentLink.config.one")}
          description={t("contentLink.config.oneHint")}
        />
      </RadioGroup>

      <p className="bg-hover text-ink-2 text-tau-sm rounded-lg px-3 py-2.5">
        {t(limit === "many" ? "contentLink.config.summaryMany" : "contentLink.config.summaryOne", {
          kinds: kindsSummary,
        })}
      </p>
    </div>
  );
};

export default ContentLinkConfigPanel;

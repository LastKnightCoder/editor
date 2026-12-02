import type { ContentPlaceholderProps } from "@tau/blog";
import { SHARE_OMITTED_NODE_TYPE, type ShareOmittedNode } from "../../contracts";
import { t } from "./i18n";
import { LoaderIcon, PuzzleIcon, RefreshIcon } from "./icons";

/** 正文里单个块的局部占位：插件未随分享发布、加载中或加载失败。只影响所在节点。 */
export function SharePlaceholder({
  state,
  plugin,
  retry,
  inline,
  element,
}: ContentPlaceholderProps) {
  if ((element as { type?: string }).type === SHARE_OMITTED_NODE_TYPE) {
    const omitted = element as unknown as ShareOmittedNode;
    return (
      <div className="share-ph">
        <PuzzleIcon className="share-ph-icon" />
        <div>
          <b>
            {t(omitted.kind === "media" ? "placeholder.omittedMedia" : "placeholder.omittedPlugin")}
          </b>
          {omitted.label}
        </div>
      </div>
    );
  }
  const name = plugin?.name || plugin?.id || "";
  if (inline) {
    const label =
      state === "loading"
        ? t("placeholder.loading", { name })
        : state === "failed"
          ? t("placeholder.failed", { name })
          : t("placeholder.missingInline");
    return (
      <span className="share-ph-inline" role={state === "loading" ? "status" : undefined}>
        {label}
        {state === "failed" && retry ? (
          <button type="button" className="share-text-button" onClick={retry}>
            {t("placeholder.retry")}
          </button>
        ) : null}
      </span>
    );
  }
  if (state === "loading")
    return (
      <div className="share-ph-loading" role="status">
        <LoaderIcon className="share-spin" />
        {t("placeholder.loading", { name })}
      </div>
    );
  if (state === "failed")
    return (
      <div className="share-ph">
        <RefreshIcon className="share-ph-icon" />
        <div>
          <b>{t("placeholder.failed", { name })}</b>
          {t("placeholder.failedHint")}
          {retry ? (
            <button type="button" className="share-text-button" onClick={retry}>
              {t("placeholder.retry")}
            </button>
          ) : null}
        </div>
      </div>
    );
  return (
    <div className="share-ph">
      <PuzzleIcon className="share-ph-icon" />
      <div>
        <b>{t("placeholder.missing")}</b>
        {t("placeholder.missingHint")}
      </div>
    </div>
  );
}

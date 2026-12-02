import { Component, useState, type ReactNode } from "react";
import { ContentRenderer, type DataResult } from "@tau/blog";
import { FadeScroll, IconButton, Tooltip, toast } from "@tau/ui";
import { locale, t } from "./i18n";
import { FlagIcon, LinkIcon, MoonIcon, SunIcon } from "./icons";
import { useShareTheme } from "./theme";
import { SharePlaceholder } from "./Placeholder";
import { ReportDialog } from "./ReportDialog";

/** 正文整体无法装配（如伴生样式缺失或发布数据自相矛盾）时，只替换纸面里的正文区。 */
class ContentBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="share-ph" role="alert">
        <div>
          <b>{t("reader.contentFailed")}</b>
          {t("reader.contentFailedHint")}
          <button type="button" className="share-text-button" onClick={() => location.reload()}>
            {t("reader.reload")}
          </button>
        </div>
      </div>
    );
  }
}

export function shareTitle(result: DataResult): string {
  const content = result.data.content;
  return "title" in content && content.title ? content.title : "";
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(location.href);
    toast.show("success", t("reader.linkCopied"));
  } catch {
    toast.show("error", t("reader.copyFailed"));
  }
}

function Preparing() {
  return (
    <div className="share-preparing" role="status" aria-label={t("reader.preparing")}>
      <span style={{ width: "100%" }} />
      <span style={{ width: "86%" }} />
      <span style={{ width: "72%" }} />
      <span style={{ width: "94%" }} />
      <span style={{ width: "48%" }} />
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label} placement="top">
      <IconButton aria-label={label} onClick={onClick}>
        {children}
      </IconButton>
    </Tooltip>
  );
}

export function ReaderPage({ shareId, result }: { shareId: string; result: DataResult }) {
  const [reporting, setReporting] = useState(false);
  const mode = useShareTheme(state => state.mode);
  const setAppearance = useShareTheme(state => state.setAppearance);
  const title = shareTitle(result);
  const dark = mode === "dark";
  return (
    <div className="share-reader">
      <FadeScroll className="share-scroll">
        <article className="share-paper">
          {title ? <h1 className="share-title">{title}</h1> : null}
          <div className="share-prose">
            <ContentBoundary key={result.dataUrl}>
              <ContentRenderer
                content={result}
                locale={locale}
                fallback={<Preparing />}
                progressive
                renderPlaceholder={SharePlaceholder}
              />
            </ContentBoundary>
          </div>
        </article>
      </FadeScroll>
      <nav className="share-dock">
        <ToolButton
          label={t(dark ? "reader.themeLight" : "reader.themeDark")}
          onClick={() => setAppearance(dark ? "light" : "dark")}
        >
          {dark ? <SunIcon width={17} height={17} /> : <MoonIcon width={17} height={17} />}
        </ToolButton>
        <ToolButton label={t("reader.copyLink")} onClick={() => void copyLink()}>
          <LinkIcon width={17} height={17} />
        </ToolButton>
        <span className="share-dock-sep" aria-hidden="true" />
        <ToolButton label={t("reader.report")} onClick={() => setReporting(true)}>
          <FlagIcon width={17} height={17} />
        </ToolButton>
      </nav>
      <ReportDialog shareId={shareId} open={reporting} onOpenChange={setReporting} />
    </div>
  );
}

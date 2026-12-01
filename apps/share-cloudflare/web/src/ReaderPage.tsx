import { Component, useState, type ReactNode } from "react";
import { ContentRenderer, type DataResult } from "@tau/blog";
import { Button, toast } from "@tau/ui";
import { locale, t } from "./i18n";
import { CalendarIcon, ClockIcon, FlagIcon, LinkIcon } from "./icons";
import { readingMinutes } from "./reading-time";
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

const formatDate = (time: number) =>
  new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(
    new Date(time)
  );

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

export function ReaderPage({ shareId, result }: { shareId: string; result: DataResult }) {
  const [reporting, setReporting] = useState(false);
  const title = shareTitle(result);
  const publishTime = result.data.meta.publishTime;
  const content = result.data.content;
  const minutes = readingMinutes("content" in content ? content.content : []);
  return (
    <div className="share-reader">
      <header className="share-top">
        <span className="share-crumb">{title || t("reader.untitled")}</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void copyLink()}
          aria-label={t("reader.copyLink")}
        >
          <LinkIcon width={14} height={14} />
          <span className="share-copy-label">{t("reader.copyLink")}</span>
        </Button>
      </header>
      <main>
        <article className="share-paper">
          {title ? <h1 className="share-title">{title}</h1> : null}
          {publishTime ? (
            <div className="share-meta">
              <span>
                <CalendarIcon width={13} height={13} />
                <time dateTime={new Date(publishTime).toISOString()}>
                  {t("reader.published", { date: formatDate(publishTime) })}
                </time>
              </span>
              <span>
                <ClockIcon width={13} height={13} />
                {t("reader.readingTime", { count: String(minutes) })}
              </span>
            </div>
          ) : null}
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
      </main>
      <footer className="share-foot">
        <span>{t("footer.sharedWith")}</span>
        <span className="share-foot-spacer" />
        <button type="button" className="share-foot-link" onClick={() => setReporting(true)}>
          <FlagIcon width={13} height={13} />
          {t("footer.report")}
        </button>
      </footer>
      <ReportDialog shareId={shareId} open={reporting} onOpenChange={setReporting} />
    </div>
  );
}

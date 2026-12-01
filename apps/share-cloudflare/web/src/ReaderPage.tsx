import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ContentRenderer, type DataResult, type OutlineHeading } from "@tau/blog";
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
  return "title" in content && typeof content.title === "string" ? content.title.trim() : "";
}

const COMPACT_CARD_BLOCK_TYPES = new Set([
  "paragraph",
  "blockquote",
  "bulleted-list",
  "numbered-list",
  "check-list",
]);

function countPlainChars(nodes: unknown, limit: number): number {
  let count = 0;
  const visit = (value: unknown) => {
    if (count > limit || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as { text?: unknown; children?: unknown };
    if (typeof node.text === "string") count += node.text.trim().length;
    if (Array.isArray(node.children)) visit(node.children);
  };
  visit(nodes);
  return count;
}

/** 无标题且内容简短、不含宽媒体块的卡片自动以紧凑纸面居中呈现。 */
function isShortCard(result: DataResult, title: string): boolean {
  if (title || result.data.meta.type !== "card") return false;
  const body = "content" in result.data.content ? result.data.content.content : [];
  if (!Array.isArray(body) || body.length === 0 || body.length > 6) return false;
  for (const node of body) {
    const type = (node as { type?: unknown })?.type;
    if (typeof type !== "string" || !COMPACT_CARD_BLOCK_TYPES.has(type)) return false;
  }
  return countPlainChars(body, 420) <= 420;
}

function formatPublishDate(timestamp: number | undefined): string {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

/** 按正文顶层节点顺序取标题 DOM，与 ContentRenderer.onOutline 的下标一一对应。 */
function topHeadingElements(prose: HTMLElement | null): HTMLElement[] {
  if (!prose) return [];
  const editor = prose.querySelector("[data-slate-editor]");
  if (!editor) return [];
  const found: HTMLElement[] = [];
  for (const block of editor.children) {
    const element = block.querySelector<HTMLElement>("[data-slate-node='element']");
    const heading = element?.querySelector<HTMLElement>(":scope > :is(h1, h2, h3, h4, h5, h6)");
    if (heading) found.push(heading);
  }
  return found;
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
    <Tooltip content={label} placement="bottom">
      <IconButton aria-label={label} onClick={onClick}>
        {children}
      </IconButton>
    </Tooltip>
  );
}

export function ReaderPage({ shareId, result }: { shareId: string; result: DataResult }) {
  const [reporting, setReporting] = useState(false);
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  const [activeHeading, setActiveHeading] = useState(0);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const proseRef = useRef<HTMLDivElement | null>(null);

  const mode = useShareTheme(state => state.mode);
  const setAppearance = useShareTheme(state => state.setAppearance);
  const title = shareTitle(result);
  const shortCard = useMemo(() => isShortCard(result, title), [result, title]);
  const publishTime = result.data.meta.publishTime;
  const publishedDate = useMemo(() => formatPublishDate(publishTime), [publishTime]);
  const dark = mode === "dark";

  useEffect(() => {
    setHeadings([]);
    setActiveHeading(0);
  }, [result.dataUrl]);

  const showToc = headings.length >= 2;
  const minLevel = useMemo(
    () => (showToc ? Math.min(...headings.map(item => item.level)) : 2),
    [headings, showToc]
  );

  useEffect(() => {
    if (!scrollEl || !showToc) return;
    let raf = 0;
    const syncActive = () => {
      raf = 0;
      const nodes = topHeadingElements(proseRef.current);
      if (!nodes.length) return;
      const containerTop = scrollEl.getBoundingClientRect().top;
      let next = 0;
      for (let index = 0; index < nodes.length; index++) {
        if (nodes[index].getBoundingClientRect().top - containerTop <= 110) next = index;
      }
      setActiveHeading(next);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(syncActive);
    };
    syncActive();
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scrollEl.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [scrollEl, showToc, headings]);

  const jumpToHeading = useCallback((index: number) => {
    const target = topHeadingElements(proseRef.current)[index];
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveHeading(index);
  }, []);

  return (
    <div className="share-reader">
      <FadeScroll className="share-scroll" scrollRef={setScrollEl}>
        <div className="share-view">
          <header className={shortCard ? "share-topbar is-short-card" : "share-topbar"}>
            <span className="share-brand" aria-label={t("app.name")}>
              <span className="share-brand-tile" aria-hidden="true">
                τ
              </span>
              <span className="share-brand-name">Tau</span>
            </span>
            <div className="share-tools">
              <ToolButton
                label={t(dark ? "reader.themeLight" : "reader.themeDark")}
                onClick={() => setAppearance(dark ? "light" : "dark")}
              >
                {dark ? <SunIcon width={17} height={17} /> : <MoonIcon width={17} height={17} />}
              </ToolButton>
              <ToolButton label={t("reader.copyLink")} onClick={() => void copyLink()}>
                <LinkIcon width={17} height={17} />
              </ToolButton>
            </div>
          </header>

          <main className={shortCard ? "share-stage-grid is-short-card" : "share-stage-grid"}>
            <article className={title ? "share-sheet" : "share-sheet no-title"}>
              {title ? (
                <>
                  <h1 className="share-title">{title}</h1>
                  <div className="share-title-rule" aria-hidden="true" />
                </>
              ) : null}
              <div className="share-prose" ref={proseRef}>
                <ContentBoundary key={result.dataUrl}>
                  <ContentRenderer
                    content={result}
                    locale={locale}
                    fallback={<Preparing />}
                    progressive
                    onOutline={setHeadings}
                    renderPlaceholder={SharePlaceholder}
                  />
                </ContentBoundary>
              </div>
              <footer className={shortCard ? "share-colophon compact" : "share-colophon"}>
                <div className="share-colophon-left">
                  <span>{t("reader.sharedVia")}</span>
                  {publishedDate ? (
                    <>
                      <span className="share-colophon-dot" aria-hidden="true" />
                      <time dateTime={new Date(publishTime).toISOString()}>{publishedDate}</time>
                    </>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="share-colophon-action"
                  onClick={() => setReporting(true)}
                >
                  <FlagIcon width={13} height={13} />
                  <span>{t("reader.report")}</span>
                </button>
              </footer>
            </article>

            {showToc ? (
              <aside className="share-toc">
                <nav className="share-toc-list" aria-label={t("reader.toc")}>
                  {headings.map((item, index) => (
                    <button
                      key={`${index}-${item.title}`}
                      type="button"
                      className={
                        "share-toc-item" +
                        (item.level > minLevel ? " sub" : "") +
                        (index === activeHeading ? " active" : "")
                      }
                      title={item.title}
                      onClick={() => jumpToHeading(index)}
                    >
                      {item.title}
                    </button>
                  ))}
                </nav>
              </aside>
            ) : null}
          </main>
        </div>
      </FadeScroll>
      <ReportDialog shareId={shareId} open={reporting} onOpenChange={setReporting} />
    </div>
  );
}

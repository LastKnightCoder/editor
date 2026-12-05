import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import { MARKDOWN_LINK_CLASS, markdownTypographyComponents } from "@tau/chat-ui";
import type { ReleaseNote } from "@/commands/updater";
import { openExternal } from "@/commands";

const remarkPlugins = [remarkGfm, remarkCjkFriendly];
// 公告允许内嵌 HTML（如 <kbd>）；升级前的公告来自远端 yml，按 GitHub 白名单净化
const rehypePlugins = [rehypeRaw, rehypeSanitize];

const components: Components = {
  ...markdownTypographyComponents,
  a: ({ href, children }) => (
    <a
      href={href}
      className={MARKDOWN_LINK_CLASS}
      onClick={event => {
        event.preventDefault();
        if (href) void openExternal(href);
      }}
    >
      {children}
    </a>
  ),
  kbd: ({ children }) => (
    <kbd className="font-tau-mono border-line-1 bg-surface text-ink-2 mx-px rounded-[5px] border px-[5px] py-px text-[0.85em]">
      {children}
    </kbd>
  ),
};

/** 公告正文：多个版本时逐版加版本号分隔，单版本由外层标题承担版本号 */
export function ReleaseNotesContent({ notes }: { notes: ReleaseNote[] }) {
  const showVersion = notes.length > 1;
  return (
    <div className="text-tau-body text-ink-1 flex flex-col gap-5">
      {notes.map(item => (
        <section key={item.version}>
          {showVersion && (
            <div className="font-tau-mono text-tau-meta text-ink-2 mb-2">v{item.version}</div>
          )}
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            components={components}
          >
            {item.note}
          </ReactMarkdown>
        </section>
      ))}
    </div>
  );
}

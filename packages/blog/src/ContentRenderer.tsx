import {
  createPluginEnvironmentStore,
  createBrowserPluginEnvironment,
  PluginEnvironmentProvider,
} from "@tau/plugins/environment-host";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { ContentRef, DataResult } from "@tau/plugins/publish-data";
import type { PublishedPluginRender } from "@tau/plugins/publish-artifacts";
import type { Descendant } from "slate";
import { Editor } from "@tau/editor";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import {
  declaredIdentity,
  loadContentStyles,
  pluginDependencies,
  settlePlugin,
  type PluginSettled,
} from "./load";
import { publishedKit } from "./kit";
import { createBlogLocaleRuntime } from "./i18n";
import { LinkContext, type LinkRenderProps } from "./contentLink";
import { outlineOf, type OutlineHeading } from "./outline";
import {
  PlaceholderContext,
  placeholderExtension,
  unrenderableTypes,
  type ContentPlaceholderProps,
  type PlaceholderStatus,
} from "./placeholder";

type PluginState = { state: "loading" } | PluginSettled;

/** 同一份数据的装配进度；plugins 与发布数据里的插件描述按下标对应。 */
interface Session {
  content: DataResult;
  plugins: PluginState[];
  /** 正文伴生样式，就绪前不显示正文。 */
  styles?: string[];
  error?: unknown;
}

const withPlugin = (session: Session, index: number, next: PluginState): Session => ({
  ...session,
  plugins: session.plugins.map((item, position) => (position === index ? next : item)),
});

export interface ContentRendererProps {
  /** 发布站提供的界面语言，不改变正文语言。 */
  locale?: string;
  /** readData 的返回值。 */
  content: DataResult;
  /** 改为渲染同一份数据里的其他正文段；默认渲染 content.data.content.content。 */
  nodes?: readonly object[];
  /** 站内链接目标对应的页面地址；不传或返回空时链接只显示文字。 */
  hrefFor?: (target: ContentRef) => string | undefined;
  /** 自定义站内链接的展示（如悬停预览）；不传时渲染为普通链接。 */
  renderLink?: (props: LinkRenderProps) => ReactNode;
  /** 正文就绪后回调顶层标题，供目录使用。 */
  onOutline?: (headings: OutlineHeading[]) => void;
  /** 正文可以显示前的内容：默认等插件与样式全部就绪，渐进模式只等正文伴生样式。 */
  fallback?: ReactNode;
  /**
   * 渐进显示：正文伴生样式就绪即显示正文，尚未加载完的插件节点先显示 loading 占位，
   * 各插件加载完成后替换为真实渲染，失败转为可重试占位。默认关闭，整篇一次显示。
   */
  progressive?: boolean;
  /** 插件没能加载或未随正文发布时，替换所在节点的局部占位；不传时用默认说明。 */
  renderPlaceholder?: (props: ContentPlaceholderProps) => ReactNode;
  className?: string;
  style?: CSSProperties;
}

export function ContentRenderer({
  content,
  locale = "zh-CN",
  nodes,
  hrefFor,
  renderLink,
  onOutline,
  fallback = null,
  progressive = false,
  renderPlaceholder,
  className,
  style,
}: ContentRendererProps) {
  const environment = useMemo(
    () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? createBrowserPluginEnvironment("web", window, {
            getSnapshot: () => locale,
            subscribe: () => () => undefined,
          })
        : {
            ...createPluginEnvironmentStore({
              platform: "web",
              locale,
              input: { coarsePointer: false, finePointer: false },
            }),
            connect: (): undefined => undefined,
          },
    [locale]
  );
  useEffect(() => environment.connect(), [environment]);
  const blogI18n = useMemo(() => createBlogLocaleRuntime(locale), []);
  useEffect(() => blogI18n.setLocale(locale), [blogI18n, locale]);
  const [session, setSession] = useState<Session>();
  const controller = useRef<AbortController>(undefined);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    const { signal } = current;
    const fail = (error: unknown) => {
      if (!signal.aborted) setSession({ content, plugins: [], error });
    };
    let dependencies: readonly PublishedPluginRender[];
    try {
      dependencies = pluginDependencies(content);
    } catch (error) {
      fail(error);
      return () => current.abort();
    }
    const plugins = dependencies.map(dependency =>
      settlePlugin(dependency, content.dataUrl, signal)
    );
    const styles = loadContentStyles(content, signal);
    if (progressive) {
      const initial: Session = { content, plugins: dependencies.map(() => ({ state: "loading" })) };
      const update = (change: (session: Session) => Session) =>
        setSession(previous =>
          signal.aborted ? previous : change(previous?.content === content ? previous : initial)
        );
      styles.then(styles => update(session => ({ ...session, styles })), fail);
      plugins.forEach((settled, index) =>
        settled.then(
          next => update(session => withPlugin(session, index, next)),
          () => undefined
        )
      );
    } else {
      Promise.all([Promise.all(plugins), styles]).then(([plugins, styles]) => {
        if (!signal.aborted) setSession({ content, plugins, styles });
      }, fail);
    }
    return () => current.abort();
  }, [content, progressive]);
  const kit = useMemo(() => publishedKit(content.settings), [content.settings]);
  const links = useMemo(
    () => ({ links: content.data.links, hrefFor, renderLink }),
    [content.data.links, hrefFor, renderLink]
  );
  const outline = useRef(onOutline);
  outline.current = onOutline;
  const current = session?.content === content ? session : undefined;
  const shown = current?.styles ? current : undefined;
  const retry = useCallback(
    (index: number) => {
      const dependency = content.data.pluginRenderers?.[index];
      const signal = controller.current?.signal;
      if (!dependency || !signal || signal.aborted) return;
      const update = (next: PluginState) =>
        setSession(previous =>
          previous?.content === content && !signal.aborted
            ? withPlugin(previous, index, next)
            : previous
        );
      update({ state: "loading" });
      settlePlugin(dependency, content.dataUrl, signal).then(update, () => undefined);
    },
    [content]
  );
  const ready = useMemo(
    () => (shown?.plugins ?? []).flatMap(item => (item.state === "ready" ? [item.plugin] : [])),
    [shown?.plugins]
  );
  const loaded = useMemo(() => ready.flatMap(plugin => plugin.extensions), [ready]);
  const body = nodes ?? ("content" in content.data.content ? content.data.content.content : []);
  const known = useMemo(
    () =>
      new Set([
        ...kit.elementTypes,
        ...loaded.flatMap(extension => extension.elements?.map(element => element.type) ?? []),
      ]),
    [kit, loaded]
  );
  // 按类型签名记忆占位扩展，调用方每次传新的 nodes 数组也不重建编辑器
  const placeholderSignature = shown
    ? JSON.stringify(unrenderableTypes(body, type => known.has(type)))
    : "[]";
  const extensions = useMemo(() => {
    const types = JSON.parse(placeholderSignature) as [string, boolean][];
    return types.length ? [...loaded, placeholderExtension(types)] : loaded;
  }, [loaded, placeholderSignature]);
  const placeholders = useMemo(() => {
    const dependencies = content.data.pluginRenderers ?? [];
    const statusOf = (type: string): PlaceholderStatus => {
      const index = dependencies.findIndex(item => item.nodeTypes.includes(type));
      const status = shown?.plugins[index];
      if (!status || status.state === "ready") return { state: "missing" };
      const plugin = declaredIdentity(dependencies[index]);
      if (status.state === "loading") return { state: "loading", plugin };
      return { state: "failed", plugin, error: status.error, retry: () => retry(index) };
    };
    return { statusOf, render: renderPlaceholder };
  }, [content, shown?.plugins, retry, renderPlaceholder]);
  if (current && "error" in current) throw current.error;
  if (!shown?.styles) return fallback;
  const styles = [
    ...ready.flatMap(plugin => (plugin.css === undefined ? [] : [plugin.css])),
    ...shown.styles,
  ];
  return (
    <PluginEnvironmentProvider source={environment}>
      <I18nRuntimeProvider runtime={blogI18n.runtime}>
        <div data-tau-content={content.data.key}>
          {styles.map((css, index) => (
            <style key={index} data-tau-content-style>
              {css}
            </style>
          ))}
          <LinkContext.Provider value={links}>
            <PlaceholderContext.Provider value={placeholders}>
              <Editor
                key={`${content.dataUrl}#${ready.length}`}
                kit={kit}
                initValue={body as unknown as Descendant[]}
                readonly
                extensions={extensions}
                className={className}
                style={style}
                onInit={(editor, value) => outline.current?.(outlineOf(editor, value))}
              />
            </PlaceholderContext.Provider>
          </LinkContext.Provider>
        </div>
      </I18nRuntimeProvider>
    </PluginEnvironmentProvider>
  );
}

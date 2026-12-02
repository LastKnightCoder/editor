import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import { defineElement, defineExtension, type ElementRenderProps } from "@tau/editor";
import type { ContentNode } from "@tau/plugins/publish-data";
import { useBlogI18n } from "./i18n";

export interface ContentPlaceholderProps {
  /**
   * loading：插件正在重新加载；failed：插件加载失败，可重试；
   * missing：发布数据里没有能显示该节点的插件（作者未随正文发布）。
   */
  state: "loading" | "failed" | "missing";
  element: ContentNode;
  inline: boolean;
  plugin?: { id: string; name: string };
  /** 失败原因，供调用方记录；不要直接展示给读者。 */
  error?: unknown;
  retry?: () => void;
}

export type PlaceholderStatus = Omit<ContentPlaceholderProps, "element" | "inline">;

interface PlaceholderContextValue {
  statusOf: (type: string) => PlaceholderStatus;
  render?: (props: ContentPlaceholderProps) => ReactNode;
}

export const PlaceholderContext = createContext<PlaceholderContextValue>({
  statusOf: () => ({ state: "missing" }),
});

const notice: CSSProperties = {
  border: "1px dashed var(--tau-line-1)",
  borderRadius: "var(--tau-radius-md)",
  color: "var(--tau-ink-3)",
};
const retryButton: CSSProperties = {
  font: "inherit",
  color: "var(--tau-accent-text, var(--tau-ink-1))",
  background: "none",
  border: 0,
  padding: 0,
  marginInlineStart: "0.5em",
  cursor: "pointer",
  textDecoration: "underline",
};

function DefaultPlaceholder({ state, plugin, retry, inline }: ContentPlaceholderProps) {
  const { t } = useBlogI18n();
  const name = plugin?.name ?? "";
  const text =
    state === "loading"
      ? t("placeholder.loading", { name })
      : state === "failed"
        ? t("placeholder.failed", { name })
        : t("placeholder.missing");
  const Tag = inline ? "span" : "div";
  return (
    <Tag
      role={state === "loading" ? "status" : undefined}
      style={{
        ...notice,
        ...(inline ? { padding: "0 0.375em" } : { padding: 16 }),
      }}
    >
      {text}
      {state === "failed" && retry ? (
        <button type="button" style={retryButton} onClick={retry}>
          {t("placeholder.retry")}
        </button>
      ) : null}
    </Tag>
  );
}

function createPlaceholder(inline: boolean) {
  return function Placeholder({ attributes, children, element }: ElementRenderProps) {
    const { statusOf, render } = useContext(PlaceholderContext);
    const props: ContentPlaceholderProps = {
      ...statusOf(element.type),
      element: element as unknown as ContentNode,
      inline,
    };
    const Tag = inline ? "span" : "div";
    return (
      <Tag {...attributes} contentEditable={false} data-tau-placeholder={props.state}>
        {render ? render(props) : <DefaultPlaceholder {...props} />}
        <span style={{ display: "none" }}>{children}</span>
      </Tag>
    );
  };
}
const InlinePlaceholder = createPlaceholder(true);
const BlockPlaceholder = createPlaceholder(false);

/**
 * 找出正文里当前装配渲染不了的元素类型，及其是否行内（父元素含文本子节点即为行内）。
 * 不进入这些元素内部：它们按 void 渲染，子树不显示。
 */
export function unrenderableTypes(
  nodes: readonly object[],
  isKnown: (type: string) => boolean
): [type: string, inline: boolean][] {
  const found = new Map<string, boolean>();
  const visit = (children: readonly unknown[]) => {
    const inline = children.some(child => typeof (child as ContentNode | null)?.text === "string");
    for (const child of children) {
      const node = child as ContentNode | null;
      if (!node || typeof node !== "object" || typeof node.text === "string") continue;
      if (typeof node.type === "string" && !isKnown(node.type)) {
        if (!found.has(node.type)) found.set(node.type, inline);
        continue;
      }
      if (Array.isArray(node.children)) visit(node.children);
    }
  };
  visit(nodes);
  return [...found].sort(([a], [b]) => a.localeCompare(b));
}

export function placeholderExtension(types: readonly [type: string, inline: boolean][]) {
  return defineExtension({
    id: "tau.published-placeholder",
    elements: types.map(([type, inline]) =>
      defineElement({
        type,
        kind: inline ? "inline" : "block",
        isVoid: true,
        render: inline ? InlinePlaceholder : BlockPlaceholder,
      })
    ),
  });
}

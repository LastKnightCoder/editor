import { createContext, useContext } from "react";
import type { EntityCandidate } from "@/types";
import type {
  ContentLinkItem,
  ContentLinkKind,
  ResolvedContentLink,
} from "./plugins/ContentLinkPlugin/types";
import { contentLinkKey } from "./plugins/ContentLinkPlugin/model";

export interface ContentLinkHost {
  resolved: ReadonlyMap<string, ResolvedContentLink>;
  search(kinds: ContentLinkKind[], keyword: string): Promise<EntityCandidate[]>;
  open(item: ContentLinkItem): Promise<void>;
  create?(kind: "card" | "article", title: string): Promise<ContentLinkItem | null>;
}

export const ContentLinkHostContext = createContext<ContentLinkHost | null>(null);

export const useContentLinkHost = (): ContentLinkHost | null => useContext(ContentLinkHostContext);

/**
 * 为纯函数（search / sort / getGroupKey）提供最近一次批量解析的标题缓存；
 * 仅在当前活动库内做展示加速，缺失时回退单元格自身缓存的 item.title。
 */
const liveTitleCache = new Map<string, string>();
let activeScope = "";

export function syncContentLinkTitleCache(
  scope: string,
  resolved: ReadonlyMap<string, ResolvedContentLink>
) {
  if (scope !== activeScope) {
    liveTitleCache.clear();
    activeScope = scope;
  }
  for (const [key, entry] of resolved) {
    if (!entry.missing && entry.title) liveTitleCache.set(key, entry.title);
    else liveTitleCache.delete(key);
  }
}

export function resolveContentLinkDisplayTitle(
  item: ContentLinkItem,
  resolved?: ReadonlyMap<string, ResolvedContentLink>
): string {
  const key = contentLinkKey(item);
  const entry = resolved?.get(key);
  if (entry) return entry.missing ? (item.title ?? "") : entry.title || item.title || "";
  return liveTitleCache.get(key) ?? item.title ?? "";
}

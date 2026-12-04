import { createContext, useContext } from "react";
import type { EntityCandidate } from "@/types";
import { getDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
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
 * 按 `${databaseName}:${connectionId}` 隔离的实时标题缓存，供纯函数（search / sort / getGroupKey）
 * 读取；切库后不会错读上一库相同 kind:id 的标题，缺失时回退单元格自身缓存的 item.title。
 */
const scopedTitleCache = new Map<string, Map<string, string>>();
const scopeHolders = new Map<string, number>();

export function retainContentLinkTitleScope(scope: string): () => void {
  scopeHolders.set(scope, (scopeHolders.get(scope) ?? 0) + 1);
  return () => {
    const next = (scopeHolders.get(scope) ?? 1) - 1;
    if (next <= 0) {
      scopeHolders.delete(scope);
      scopedTitleCache.delete(scope);
    } else {
      scopeHolders.set(scope, next);
    }
  };
}

function currentActiveScope(): string {
  const databaseName = useSettingStore.getState().setting.database.active;
  const connectionId = getDatabaseConnection(databaseName)?.connectionId ?? "";
  return `${databaseName}:${connectionId}`;
}

/** 同步指定 scope 的标题缓存；返回标题集合是否发生实际变化，供宿主决定是否触发投影重算 */
export function syncContentLinkTitleCache(
  scope: string,
  resolved: ReadonlyMap<string, ResolvedContentLink>
): boolean {
  let bucket = scopedTitleCache.get(scope);
  if (!bucket) {
    bucket = new Map();
    scopedTitleCache.set(scope, bucket);
  }
  let changed = false;
  for (const [key, entry] of resolved) {
    const next = !entry.missing && entry.title ? entry.title : undefined;
    const prev = bucket.get(key);
    if (next === undefined) {
      if (bucket.has(key)) {
        bucket.delete(key);
        changed = true;
      }
    } else if (prev !== next) {
      bucket.set(key, next);
      changed = true;
    }
  }
  return changed;
}

export function clearContentLinkTitleScope(scope: string) {
  scopedTitleCache.delete(scope);
}

export function resolveContentLinkDisplayTitle(
  item: ContentLinkItem,
  resolved?: ReadonlyMap<string, ResolvedContentLink>
): string {
  const key = contentLinkKey(item);
  const entry = resolved?.get(key);
  if (entry) return entry.missing ? (item.title ?? "") : entry.title || item.title || "";
  const bucket = scopedTitleCache.get(currentActiveScope());
  return bucket?.get(key) ?? item.title ?? "";
}

import { invoke } from "@/electron";
import type {
  EntityCandidate,
  EntityLocation,
  EntityLocationKind,
  EntitySearchParams,
} from "@/types";
import type { CatalogSearchResult, CatalogSearchType } from "@/types/search";
import type {
  ContentLinkRef,
  ResolvedContentLink,
} from "@/features/shared/database/plugins/ContentLinkPlugin/types";

export function searchCatalog(params: {
  types: CatalogSearchType[];
  keyword: string;
  limit?: number;
}): Promise<CatalogSearchResult[]> {
  return invoke("catalog:search", params);
}

/** 通用实体检索：按类型 LIKE 检索标题 / 正文，空关键字按最近更新（EntityPicker 数据源） */
export async function searchEntities(params: EntitySearchParams): Promise<EntityCandidate[]> {
  return invoke("entity:search", params);
}

/** 由正文 content 反查所属实体（只存了 contentId 的关联用来跳转）；找不到返回 null */
export async function locateEntity(params: {
  contentId: number;
  kind?: EntityLocationKind;
}): Promise<EntityLocation | null> {
  return invoke("entity:locate", params);
}

/** 批量解析数据库「关联内容」列引用的实体标题与存活状态 */
export async function resolveEntitiesBatch(params: {
  refs: ContentLinkRef[];
}): Promise<Record<string, ResolvedContentLink>> {
  return invoke("entity:resolve-batch", params);
}

/**
 * 侧边栏分组与组内条目排序的纯函数内核。
 *
 * 规则：
 * - 已知 ID 按已保存顺序排列；
 * - 缺失 ID（已隐藏功能或停用插件）渲染时跳过，但在持久化结构里保留相对位置（幽灵占位）；
 * - 新增 ID（官方新功能、新安装插件或新分组）按默认声明顺序追加到所属分组/列表末尾。
 */

export interface SidebarOrder {
  groups: string[];
  items: Record<string, string[]>;
}

const MAX_GROUPS = 200;
const MAX_ITEMS = 500;
const MAX_ID_LENGTH = 256;

function isValidId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_ID_LENGTH &&
    id !== "__proto__" &&
    id !== "constructor" &&
    id !== "prototype"
  );
}

/** 本机持久化与写入共用校验，禁止危险键与超限数据进入排序内核。 */
export function normalizeSidebarOrder(value: unknown): SidebarOrder {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("侧边栏顺序无效");
  }
  const { groups, items } = value as { groups?: unknown; items?: unknown };
  if (
    !Array.isArray(groups) ||
    groups.length > MAX_GROUPS ||
    [...groups].some(id => !isValidId(id))
  ) {
    throw new Error("侧边栏分组顺序无效");
  }
  if (!items || typeof items !== "object" || Array.isArray(items)) {
    throw new Error("侧边栏条目顺序无效");
  }
  const entries = Object.entries(items);
  if (entries.length > MAX_GROUPS) throw new Error("侧边栏条目分组过多");
  const normalizedItems: Record<string, string[]> = Object.create(null);
  for (const [groupId, list] of entries) {
    if (
      !isValidId(groupId) ||
      !Array.isArray(list) ||
      list.length > MAX_ITEMS ||
      [...list].some(id => !isValidId(id))
    ) {
      throw new Error("侧边栏条目顺序无效");
    }
    normalizedItems[groupId] = [...new Set(list)];
  }
  return { groups: [...new Set(groups)], items: normalizedItems };
}

export interface OrderableNavSection<T extends { key: string } = { key: string }> {
  id: string;
  items: readonly T[];
}

/** 按用户自定义顺序重排分组与组内条目；未保存或空顺序时保持默认顺序。 */
export function applySidebarOrder<T extends { key: string }, S extends OrderableNavSection<T>>(
  sections: readonly S[],
  saved?: SidebarOrder | null
): S[] {
  if (!saved) return [...sections];

  const byId = new Map(sections.map(section => [section.id, section]));
  const orderedGroups: S[] = [];
  const seenGroups = new Set<string>();

  for (const id of saved.groups) {
    const section = byId.get(id);
    if (section && !seenGroups.has(id)) {
      orderedGroups.push(section);
      seenGroups.add(id);
    }
  }
  for (const section of sections) {
    if (!seenGroups.has(section.id)) {
      orderedGroups.push(section);
      seenGroups.add(section.id);
    }
  }

  return orderedGroups.map(section => {
    const savedKeys = saved.items[section.id];
    if (!savedKeys?.length) return section;

    const itemByKey = new Map(section.items.map(item => [item.key, item]));
    const orderedItems: T[] = [];
    const seenItems = new Set<string>();

    for (const key of savedKeys) {
      const item = itemByKey.get(key);
      if (item && !seenItems.has(key)) {
        orderedItems.push(item);
        seenItems.add(key);
      }
    }
    for (const item of section.items) {
      if (!seenItems.has(item.key)) {
        orderedItems.push(item);
        seenItems.add(item.key);
      }
    }
    return { ...section, items: orderedItems };
  });
}

/** 基于当前已知全集与已保存快照合成完整顺序，不丢弃停用/隐藏项的幽灵占位。 */
export function mergeFullSidebarOrder(
  allSections: readonly OrderableNavSection[],
  saved?: SidebarOrder | null
): SidebarOrder {
  const groups: string[] = [];
  const seenGroups = new Set<string>();
  for (const id of saved?.groups ?? []) {
    if (!seenGroups.has(id)) {
      groups.push(id);
      seenGroups.add(id);
    }
  }
  for (const section of allSections) {
    if (section.items.length > 0 && !seenGroups.has(section.id)) {
      groups.push(section.id);
      seenGroups.add(section.id);
    }
  }

  const items: Record<string, string[]> = Object.create(null);
  for (const [groupId, list] of Object.entries(saved?.items ?? {})) {
    items[groupId] = [...new Set(list)];
  }
  for (const section of allSections) {
    const current = items[section.id] ? [...items[section.id]] : [];
    const seen = new Set(current);
    for (const item of section.items) {
      if (!seen.has(item.key)) {
        current.push(item.key);
        seen.add(item.key);
      }
    }
    if (current.length > 0) items[section.id] = current;
  }

  return { groups, items };
}

/**
 * 组内重排条目：按当前可见列表的起止下标定位锚点，在完整列表里做局部移动，
 * 避免抹掉中间被隐藏功能或停用插件的幽灵位置。
 */
export function reorderSidebarItem(
  allSections: readonly OrderableNavSection[],
  saved: SidebarOrder | null | undefined,
  groupId: string,
  visibleKeys: readonly string[],
  fromIndex: number,
  toIndex: number
): SidebarOrder {
  const next = mergeFullSidebarOrder(allSections, saved);
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= visibleKeys.length ||
    toIndex >= visibleKeys.length
  ) {
    return next;
  }

  const dragKey = visibleKeys[fromIndex];
  const anchorKey = visibleKeys[toIndex];
  const list = (next.items[groupId] ?? [...visibleKeys]).filter(key => key !== dragKey);
  const anchorIndex = list.indexOf(anchorKey);

  if (toIndex < fromIndex) {
    list.splice(anchorIndex < 0 ? 0 : anchorIndex, 0, dragKey);
  } else {
    list.splice(anchorIndex < 0 ? list.length : anchorIndex + 1, 0, dragKey);
  }

  next.items[groupId] = list;
  return next;
}

/**
 * 重排分组：按当前可见分组列表的起止下标定位锚点，在完整列表里做局部移动，
 * 保留未激活/空分组的相对位置。
 */
export function reorderSidebarGroup(
  allSections: readonly OrderableNavSection[],
  saved: SidebarOrder | null | undefined,
  visibleGroupIds: readonly string[],
  fromIndex: number,
  toIndex: number
): SidebarOrder {
  const next = mergeFullSidebarOrder(allSections, saved);
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= visibleGroupIds.length ||
    toIndex >= visibleGroupIds.length
  ) {
    return next;
  }

  const dragId = visibleGroupIds[fromIndex];
  const anchorId = visibleGroupIds[toIndex];
  const groups = next.groups.filter(id => id !== dragId);
  const anchorIndex = groups.indexOf(anchorId);

  if (toIndex < fromIndex) {
    groups.splice(anchorIndex < 0 ? 0 : anchorIndex, 0, dragId);
  } else {
    groups.splice(anchorIndex < 0 ? groups.length : anchorIndex + 1, 0, dragId);
  }

  next.groups = groups;
  return next;
}

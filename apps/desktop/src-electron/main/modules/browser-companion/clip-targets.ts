import type Database from "better-sqlite3";
import type {
  ClipTargetsResult,
  ClipProjectOption,
  ClipProjectParentOption,
  ClipNotebookOption,
} from "@tau/shared/browser-companion";
import type { LLMProviderSetting } from "@/types/pi-llm";
import { normalizeWebPageUrl } from "@/entity/excerpt/web";
import type { SqliteRow } from "../../types/table";
import userSettingModule from "../user-setting";
import { listArchivesForUrls } from "./clip-archives";
const MAX_PARENT_DEPTH = 2;
const MAX_TAG_SUGGESTIONS = 20;
export const parseIntArray = (raw: unknown): number[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is number => typeof item === "number" && Number.isSafeInteger(item)
        )
      : [];
  } catch {
    return [];
  }
};

const parseStringArray = (raw: unknown): string[] => {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
};

export const topRecentTags = (
  db: Database.Database,
  table: "articles" | "cards" | "pdfs"
): string[] => {
  const where = table === "articles" ? "WHERE COALESCE(is_delete, 0) = 0" : "";
  const rows = db
    .prepare(`SELECT tags FROM ${table} ${where} ORDER BY update_time DESC LIMIT 120`)
    .all() as SqliteRow[];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const row of rows) {
    for (const tag of parseStringArray(row.tags)) {
      if (seen.has(tag)) continue;
      seen.add(tag);
      result.push(tag);
      if (result.length >= MAX_TAG_SUGGESTIONS) return result;
    }
  }
  return result;
};

/** 查询当前库中所有未归档文档树项目与可选挂靠目录（剪藏与视频笔记共用） */
export function listClipProjects(db: Database.Database): ClipProjectOption[] {
  const projectRows = db
    .prepare(
      `SELECT id, title, children, last_open_time, update_time
         FROM project
        WHERE COALESCE(archived, 0) = 0 AND COALESCE(project_type, 'document-tree') = 'document-tree'
        ORDER BY COALESCE(last_open_time, 0) DESC, update_time DESC
        LIMIT 50`
    )
    .all() as SqliteRow[];

  const itemRows = db
    .prepare(
      `SELECT id, title, children, project_item_type, ref_type
         FROM project_item`
    )
    .all() as SqliteRow[];
  const itemById = new Map<
    number,
    { id: number; title: string; children: number[]; type: string; refType: string }
  >();
  for (const row of itemRows) {
    itemById.set(Number(row.id), {
      id: Number(row.id),
      title: String(row.title ?? ""),
      children: parseIntArray(row.children),
      type: String(row.project_item_type ?? "document"),
      refType: String(row.ref_type ?? ""),
    });
  }

  return projectRows.map(row => {
    const rootChildren = parseIntArray(row.children);
    const parents: ClipProjectParentOption[] = [];
    const visited = new Set<number>();
    let itemCount = 0;
    let webCount = 0;

    const walk = (ids: number[], depth: number) => {
      for (const id of ids) {
        if (visited.has(id)) continue;
        visited.add(id);
        const item = itemById.get(id);
        if (!item) continue;
        itemCount += 1;
        if (item.type === "web-view" || item.refType === "web-link") webCount += 1;
        // 文档 / 分组节点可作为挂靠目录（不把网页/PDF/视频本身当作目录）
        if (depth <= MAX_PARENT_DEPTH && (item.type === "document" || item.children.length > 0)) {
          parents.push({ id: item.id, title: item.title, depth });
        }
        if (item.children.length > 0) walk(item.children, depth + 1);
      }
    };
    walk(rootChildren, 0);

    return {
      id: Number(row.id),
      title: String(row.title ?? ""),
      itemCount,
      webCount,
      lastOpenTime: row.last_open_time ? Number(row.last_open_time) : null,
      parents,
    };
  });
}

/** 查询可选目标与该 URL 已有归档 */
export async function getClipTargets(
  raw: unknown,
  db: Database.Database
): Promise<ClipTargetsResult> {
  const value = (raw ?? {}) as Record<string, unknown>;
  const url = normalizeWebPageUrl(String(value.url ?? ""));
  if (!url) throw new Error("url 必须是 http(s) 地址");

  const projects = listClipProjects(db);

  // 2. Notebook 列表（未归档）
  const notebookRows = db
    .prepare(
      `SELECT vlp.id, vlp.title, vlp.update_time,
              (SELECT COUNT(*) FROM vibe_learning_resources vlr WHERE vlr.project_id = vlp.id) AS resource_count
         FROM vibe_learning_project vlp
        WHERE COALESCE(vlp.archived, 0) = 0
        ORDER BY COALESCE(vlp.last_open_time, 0) DESC, vlp.update_time DESC
        LIMIT 50`
    )
    .all() as SqliteRow[];
  const notebooks: ClipNotebookOption[] = notebookRows.map(row => ({
    id: Number(row.id),
    title: String(row.title ?? ""),
    resourceCount: Number(row.resource_count ?? 0),
    updateTime: Number(row.update_time ?? 0),
  }));

  // 3. webClip LLM 模型状态（只返回是否有模型与模型名，不外发密钥）
  const setting = (await userSettingModule.getSettingSnapshot()) as Record<string, unknown>;
  const providers = Array.isArray(setting.llmProviders)
    ? (setting.llmProviders as LLMProviderSetting[])
    : [];
  const usage = (
    setting.llmUsageSettings as
      | Record<string, { providerId?: string; modelId?: string }>
      | undefined
  )?.webClip;
  const provider = usage ? providers.find(item => item.id === usage.providerId) : undefined;
  const model = provider?.models?.find(item => item.id === usage?.modelId);

  return {
    contextId: "",
    tasks: [],
    hasLlmModel: Boolean(provider && model),
    ...(model ? { llmModelLabel: model.name || model.id } : {}),
    projects,
    notebooks,
    articleTags: topRecentTags(db, "articles"),
    cardTags: topRecentTags(db, "cards"),
    archives: listArchivesForUrls(db, [url]).get(url) ?? [],
  };
}

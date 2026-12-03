/**
 * 站点防打扰与阅读偏好（chrome.storage.local，零额外权限，多标签页通过 storage.onChanged 实时同步）。
 * 兼容旧版 `hidden:<host>` 布尔键：读取时自动折算为 `{ hideOrb: true, muteSelection: false }`，
 * 写入或恢复默认时顺手清理旧键，避免两处状态分叉。
 */
import { storageGet } from "./chrome-storage";

export const SITE_PREF_PREFIX = "site-pref:";
export const LEGACY_HIDDEN_PREFIX = "hidden:";
export const READING_PREFS_KEY = "reading.prefs";

export interface SitePref {
  hideOrb: boolean;
  muteSelection: boolean;
}

export interface SitePrefEntry extends SitePref {
  host: string;
  updatedAt: number;
}

export interface ReadingPrefs {
  /** 选中文字出现工具条时支持单键快捷键（1–5 / N / Q / A / C / Del） */
  selectionShortcuts: boolean;
  /** 悬停正文大图时右上角显示轻量「问这张图 / 摘录」胶囊 */
  imageHoverPill: boolean;
}

export const DEFAULT_SITE_PREF: Readonly<SitePref> = {
  hideOrb: false,
  muteSelection: false,
};

export const DEFAULT_READING_PREFS: Readonly<ReadingPrefs> = {
  selectionShortcuts: true,
  imageHoverPill: true,
};

export const normalizeHost = (host: string): string => host.trim().toLowerCase();

export const sitePrefKey = (host: string): string => `${SITE_PREF_PREFIX}${normalizeHost(host)}`;

export const legacyHiddenKey = (host: string): string =>
  `${LEGACY_HIDDEN_PREFIX}${normalizeHost(host)}`;

export function parseReadingPrefs(raw: unknown): ReadingPrefs {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<ReadingPrefs>;
  return {
    selectionShortcuts:
      typeof value.selectionShortcuts === "boolean"
        ? value.selectionShortcuts
        : DEFAULT_READING_PREFS.selectionShortcuts,
    imageHoverPill:
      typeof value.imageHoverPill === "boolean"
        ? value.imageHoverPill
        : DEFAULT_READING_PREFS.imageHoverPill,
  };
}

export function parseSitePref(raw: unknown, legacyHidden?: unknown): SitePref {
  if (raw && typeof raw === "object") {
    const value = raw as Partial<SitePref>;
    return {
      hideOrb: Boolean(value.hideOrb),
      muteSelection: Boolean(value.muteSelection),
    };
  }
  if (legacyHidden === true) {
    return { hideOrb: true, muteSelection: false };
  }
  return { ...DEFAULT_SITE_PREF };
}

export async function readReadingPrefs(): Promise<ReadingPrefs> {
  return parseReadingPrefs(await storageGet<unknown>(READING_PREFS_KEY));
}

export async function writeReadingPrefs(patch: Partial<ReadingPrefs>): Promise<ReadingPrefs> {
  const next: ReadingPrefs = {
    ...(await readReadingPrefs()),
    ...patch,
  };
  await chrome.storage.local.set({ [READING_PREFS_KEY]: next });
  return next;
}

export async function readSitePref(host: string): Promise<SitePref> {
  const normalized = normalizeHost(host);
  if (!normalized) return { ...DEFAULT_SITE_PREF };
  const key = sitePrefKey(normalized);
  const legacyKey = legacyHiddenKey(normalized);
  const result = (await chrome.storage.local.get([key, legacyKey])) as Record<string, unknown>;
  return parseSitePref(result[key], result[legacyKey]);
}

export async function writeSitePref(host: string, patch: Partial<SitePref>): Promise<SitePref> {
  const normalized = normalizeHost(host);
  if (!normalized) return { ...DEFAULT_SITE_PREF };
  const current = await readSitePref(normalized);
  const next: SitePref = {
    hideOrb: patch.hideOrb ?? current.hideOrb,
    muteSelection: patch.muteSelection ?? current.muteSelection,
  };
  const key = sitePrefKey(normalized);
  const legacyKey = legacyHiddenKey(normalized);
  if (!next.hideOrb && !next.muteSelection) {
    await chrome.storage.local.remove([key, legacyKey]);
    return next;
  }
  await chrome.storage.local.set({
    [key]: { ...next, updatedAt: Date.now() },
  });
  await chrome.storage.local.remove(legacyKey).catch(() => undefined);
  return next;
}

export function listSitePrefs(snapshot: Record<string, unknown>): SitePrefEntry[] {
  const byHost = new Map<string, SitePrefEntry>();
  for (const [key, value] of Object.entries(snapshot)) {
    if (key.startsWith(SITE_PREF_PREFIX)) {
      const host = normalizeHost(key.slice(SITE_PREF_PREFIX.length));
      if (!host || !value || typeof value !== "object") continue;
      const pref = parseSitePref(value);
      if (!pref.hideOrb && !pref.muteSelection) continue;
      const rawUpdated = (value as { updatedAt?: unknown }).updatedAt;
      byHost.set(host, {
        host,
        ...pref,
        updatedAt: typeof rawUpdated === "number" ? rawUpdated : 0,
      });
    }
  }
  for (const [key, value] of Object.entries(snapshot)) {
    if (!key.startsWith(LEGACY_HIDDEN_PREFIX) || value !== true) continue;
    const host = normalizeHost(key.slice(LEGACY_HIDDEN_PREFIX.length));
    if (!host || byHost.has(host)) continue;
    byHost.set(host, { host, hideOrb: true, muteSelection: false, updatedAt: 0 });
  }
  return [...byHost.values()].sort(
    (a, b) => b.updatedAt - a.updatedAt || a.host.localeCompare(b.host)
  );
}

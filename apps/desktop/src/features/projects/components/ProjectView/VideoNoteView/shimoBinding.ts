const bindingKey = (databaseName: string, itemId: number) =>
  `tau:video-note:shimo:v1:${encodeURIComponent(databaseName)}:${itemId}`;
const modeKey = (databaseName: string, itemId: number) =>
  `tau:video-note:shimo-mode:v1:${encodeURIComponent(databaseName)}:${itemId}`;

export type ShimoMode = "native" | "external";

export function normalizeShimoUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function readShimoBinding(databaseName: string, itemId: number): string | null {
  try {
    const value = localStorage.getItem(bindingKey(databaseName, itemId));
    return value ? normalizeShimoUrl(value) : null;
  } catch {
    return null;
  }
}

export function saveShimoBinding(databaseName: string, itemId: number, url: string): void {
  const normalized = normalizeShimoUrl(url);
  if (!normalized) throw new Error("无效的石墨文档地址");
  localStorage.setItem(bindingKey(databaseName, itemId), normalized);
}

export function readShimoMode(databaseName: string, itemId: number): ShimoMode {
  try {
    const value = localStorage.getItem(modeKey(databaseName, itemId));
    return value === "native" ? "native" : "external";
  } catch {
    return "external";
  }
}

export function saveShimoMode(databaseName: string, itemId: number, mode: ShimoMode): void {
  localStorage.setItem(modeKey(databaseName, itemId), mode);
}

export function clearShimoBinding(databaseName: string, itemId: number): void {
  localStorage.removeItem(bindingKey(databaseName, itemId));
  localStorage.removeItem(modeKey(databaseName, itemId));
}

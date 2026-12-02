import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeLocalResourcePath } from "@tau/shared/resource-path";
export function localResourcePath(value: string, appDirectory: string): string | null {
  value = normalizeLocalResourcePath(value);
  if (value.startsWith("file:")) return fileURLToPath(value);
  if (value.startsWith("ltoh:///")) return decodeURIComponent(value.slice("ltoh:///".length));
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    const relative = value.slice(2).replace(/\\/g, "/");
    // 历史 Windows 引用跨平台读取，应用内资源跟随当前资料目录。
    return relative.startsWith(".editor/")
      ? join(appDirectory, relative.slice(".editor/".length))
      : join(resolve(appDirectory, ".."), relative);
  }
  if (isAbsolute(value)) return resolve(value);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (["localhost", "127.0.0.1"].includes(url.hostname) && url.port === "24678") {
    const path = resolve(appDirectory, `.${decodeURIComponent(url.pathname)}`);
    if (!path.startsWith(resolve(appDirectory) + sep)) throw new Error("本地资源路径不合法");
    return path;
  }
  return null;
}

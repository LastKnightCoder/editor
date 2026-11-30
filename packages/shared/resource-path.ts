/** 本地资源引用使用正斜杠，避免 Windows 的反斜杠被 Markdown 当作转义。 */
export function normalizeLocalResourcePath(value: string): string {
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return value;
  // 旧图片引用中的 `~\.editor` 经过 Markdown 后可能丢失 `\.` 的反斜杠。
  return value.replace(/^~\.editor(?=[\\/])/, "~/.editor").replace(/\\/g, "/");
}

export interface LibraryResourceContext {
  directory: string;
  home: string;
  locationId: string;
  historicalDirectories?: readonly string[];
}

const slash = (value: string) => value.replace(/\\/g, "/");
const withoutTrailingSlash = (value: string) => slash(value).replace(/\/+$/, "");
const windowsPath = (value: string) => /^[a-z]:\//i.test(value) || value.startsWith("//");

function relativeTo(directory: string, filename: string): string | null {
  const base = withoutTrailingSlash(directory);
  const actual = slash(filename);
  const lower = windowsPath(base);
  const comparedBase = lower ? base.toLowerCase() : base;
  const comparedPath = lower ? actual.toLowerCase() : actual;
  if (comparedPath === comparedBase) return "";
  return comparedPath.startsWith(comparedBase + "/") ? actual.slice(base.length + 1) : null;
}

function safeRelative(value: string): string {
  const relative = slash(value);
  const segments = relative.split("/");
  if (
    !relative ||
    segments.some(
      segment =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.includes(":") ||
        segment.includes("\0")
    )
  )
    throw new Error("本库资源地址超出目录或包含无效路径");
  return relative;
}

function decodePath(value: string): string {
  return value
    .split("/")
    .map(segment => {
      const decoded = decodeURIComponent(segment);
      if (decoded.includes("/") || decoded.includes("\\") || decoded.includes("\0"))
        throw new Error("资源地址包含无效的编码分隔符");
      return decoded;
    })
    .join("/");
}

function localProtocolPath(value: string): string | null {
  if (value.startsWith("ltoh:///")) return decodePath(value.slice("ltoh:///".length));
  if (!/^file:\/\//i.test(value)) return null;
  const parsed = new URL(value);
  let pathname = decodePath(parsed.pathname);
  if (/^\/[a-z]:\//i.test(pathname)) pathname = pathname.slice(1);
  return parsed.hostname ? `//${parsed.hostname}${pathname}` : pathname;
}

function httpRelative(value: string, context: LibraryResourceContext): string | null {
  const match = /^(https?):\/\/([^/?#]+)([^?#]*)/i.exec(value);
  if (!match) return null;
  const origin = new URL(`${match[1]}://${match[2]}`);
  if (
    origin.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) ||
    origin.port !== "24678" ||
    origin.username ||
    origin.password
  )
    return null;
  const relative = safeRelative(decodePath(match[3].replace(/^\//, "")));
  if (!relative.startsWith("libraries/")) return relative;
  const [, locationId, ...segments] = relative.split("/");
  if (locationId !== context.locationId) throw new Error("资源所属数据库或位置已更改，请重新读取");
  return safeRelative(segments.join("/"));
}

/** 托管引用只在所属库上下文内展开，真实 HOME 与外部文件保持自己的位置。 */
export function resolveLibraryResourcePath(
  reference: string,
  context: LibraryResourceContext
): string {
  const value = normalizeLocalResourcePath(reference);
  if (value.startsWith("~/.editor/"))
    return `${withoutTrailingSlash(context.directory)}/${safeRelative(value.slice("~/.editor/".length))}`;
  const http = httpRelative(value, context);
  if (http !== null) return `${withoutTrailingSlash(context.directory)}/${http}`;
  const local = localProtocolPath(value) ?? value;
  for (const directory of [context.directory, ...(context.historicalDirectories ?? [])]) {
    const relative = relativeTo(directory, local);
    if (relative !== null)
      return `${withoutTrailingSlash(context.directory)}/${safeRelative(relative)}`;
  }
  return local.startsWith("~/") ? `${withoutTrailingSlash(context.home)}${local.slice(1)}` : local;
}

/** 写入正文的地址不包含本机盘符、位置代次或 HTTP 挂载身份。 */
export function toLibraryResourceReference(filename: string, directory: string): string {
  const relative = relativeTo(directory, filename);
  if (relative === null) throw new Error("文件不属于当前数据库目录");
  return `~/.editor/${safeRelative(relative)}`;
}

/** 运行时预览地址显式绑定位置，切库后不可能改指到另一个库的同名资源。 */
export function libraryResourceUrl(reference: string, context: LibraryResourceContext): string {
  if (!/^[A-Za-z\d_-]{1,128}$/.test(context.locationId)) throw new Error("资源位置标识无效");
  const filename = resolveLibraryResourcePath(reference, context);
  const relative = relativeTo(context.directory, filename);
  if (relative === null) throw new Error("文件不属于当前数据库目录");
  return `http://localhost:24678/libraries/${context.locationId}/${safeRelative(relative).split("/").map(encodeURIComponent).join("/")}`;
}

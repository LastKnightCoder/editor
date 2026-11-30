import { normalizeRelativePath } from "@tau/content-import";

export function resolveSourceFile(
  path: string,
  url: string,
  files: ReadonlySet<string>
): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:|^[\\/]/i.test(url)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return undefined;
  }
  if (!decoded) return undefined;
  const scoped = path.match(/^(@archives\/[^/]+\/)/)?.[1] ?? "";
  for (const candidate of [
    normalizeRelativePath(`${path.split("/").slice(0, -1).join("/")}/${decoded}`),
    normalizeRelativePath(scoped + decoded),
  ])
    if (candidate && files.has(candidate)) return candidate;
  return undefined;
}

import { isDirectory } from "@/commands/file";
import { isZipPath } from "@/utils/content-transfer/source";
import { getImporters, prepareImporters } from "@/services/content-importers";

export type DropSource =
  | { kind: "ok"; input: string | string[] }
  | { kind: "mixed" }
  | { kind: "unsupported"; names: string[] };

const extensionOf = (path: string) => path.split(".").pop()?.toLowerCase() ?? "";

/**
 * 拖入的文件转成导入来源：单个文件夹 / ZIP，或多个可识别文件。
 * 支持的扩展名来自已注册导入器，插件新增格式后自动支持。
 */
export async function readDropSource(files: readonly File[]): Promise<DropSource | null> {
  const paths = files
    .map(file => window.electron.getPathForFile?.(file))
    .filter((path): path is string => !!path);
  if (!paths.length) return null;
  await prepareImporters();
  const directories = await Promise.all(paths.map(path => isDirectory(path).catch(() => false)));
  if (directories.some(Boolean)) {
    return paths.length === 1 ? { kind: "ok", input: paths[0] } : { kind: "mixed" };
  }
  if (paths.length === 1 && isZipPath(paths[0])) return { kind: "ok", input: paths[0] };
  const known = new Set(getImporters().flatMap(importer => importer.extensions));
  const unsupported = paths.filter(path => !known.has(extensionOf(path)) && !isZipPath(path));
  if (unsupported.length)
    return { kind: "unsupported", names: unsupported.map(path => path.split(/[\\/]/).pop()!) };
  return { kind: "ok", input: paths.length === 1 ? paths[0] : paths };
}

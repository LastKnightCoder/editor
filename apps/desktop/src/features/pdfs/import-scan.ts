/**
 * 导入前的文件收集：拖入的文件夹递归展开（webkitGetAsEntry），「选择文件夹」取 webkitRelativePath；
 * 每份记下所在的相对目录段，供按文件夹映射层级标签。
 */

import { isSupportedBookFile } from "@/features/ebooks/model";

export interface ScannedPdf {
  file: File;
  /** 相对拖入 / 选择根的目录段（含顶层文件夹名）；直接拖入的文件为空数组 */
  dirs: string[];
}

type Entry = FileSystemEntry;

const readEntries = (dir: FileSystemDirectoryEntry) =>
  new Promise<Entry[]>((resolve, reject) => {
    const reader = dir.createReader();
    const all: Entry[] = [];
    // readEntries 每次最多返回一批（Chromium 100 条），读到空数组才算完
    const next = () =>
      reader.readEntries(batch => {
        if (!batch.length) return resolve(all);
        all.push(...batch);
        next();
      }, reject);
    next();
  });

const entryFile = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function walk(entry: Entry, dirs: string[], out: ScannedPdf[]) {
  if (entry.isFile) {
    const file = await entryFile(entry as FileSystemFileEntry);
    if (isSupportedBookFile(file)) out.push({ file, dirs });
    return;
  }
  if (entry.isDirectory) {
    const children = await readEntries(entry as FileSystemDirectoryEntry);
    for (const child of children) await walk(child, [...dirs, entry.name], out);
  }
}

/** 拖放：有文件夹时递归展开；拿不到 entry（非 Chromium）时退回平铺文件列表 */
export async function scanDataTransfer(data: DataTransfer): Promise<ScannedPdf[]> {
  const entries = Array.from(data.items)
    .map(item => (item.kind === "file" ? item.webkitGetAsEntry?.() : null))
    .filter((entry): entry is Entry => Boolean(entry));
  if (!entries.length) return Array.from(data.files).map(file => ({ file, dirs: [] }));
  const out: ScannedPdf[] = [];
  for (const entry of entries) await walk(entry, [], out);
  return out;
}

/** <input webkitdirectory> 的结果：相对路径首段是所选文件夹名 */
export function scanDirectoryInput(files: File[]): ScannedPdf[] {
  return files.filter(isSupportedBookFile).map(file => ({
    file,
    dirs: (file.webkitRelativePath || file.name).split("/").slice(0, -1),
  }));
}

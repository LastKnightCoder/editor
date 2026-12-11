import fs from "node:fs/promises";
import path from "node:path";

/** macOS 在不原生保存扩展属性的磁盘上为普通文件和目录维护 AppleDouble 旁文件。 */
export async function isAppleDoubleFile(filename: string): Promise<boolean> {
  const name = path.basename(filename);
  if (!name.startsWith("._") || name.length === 2) return false;
  const base = await fs.lstat(path.join(path.dirname(filename), name.slice(2))).catch(error => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (!base || (!base.isFile() && !base.isDirectory()) || base.isSymbolicLink()) return false;
  const info = await fs.lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 82) return false;
  const file = await fs.open(filename, "r");
  try {
    const header = Buffer.alloc(50);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (
      bytesRead !== header.length ||
      header.readUInt32BE(0) !== 0x00051607 ||
      header.readUInt32BE(4) !== 0x00020000 ||
      header.readUInt16BE(24) !== 2
    )
      return false;
    const entries = [26, 38].map(offset => ({
      id: header.readUInt32BE(offset),
      offset: header.readUInt32BE(offset + 4),
      length: header.readUInt32BE(offset + 8),
    }));
    if (
      !(
        entries.some(entry => entry.id === 9 && entry.length >= 32) &&
        entries.some(entry => entry.id === 2) &&
        entries.every(entry => entry.offset >= 50 && entry.offset + entry.length <= info.size)
      )
    )
      return false;
    const resource = entries.find(entry => entry.id === 2);
    if (!resource) return false;
    if (resource.length === 0) return true;
    // 实际资源分叉可能承载用户数据；只排除系统生成的空资源分叉。
    if (resource.length !== 286) return false;
    const fork = Buffer.alloc(resource.length);
    const read = await file.read(fork, 0, fork.length, resource.offset);
    return (
      read.bytesRead === fork.length &&
      fork.readUInt32BE(0) === 256 &&
      fork.readUInt32BE(4) === 256 &&
      fork.readUInt32BE(8) === 0 &&
      fork.readUInt32BE(12) === 30 &&
      fork.readUInt32BE(256) === 256 &&
      fork.readUInt32BE(260) === 256 &&
      fork.readUInt32BE(264) === 0 &&
      fork.readUInt32BE(268) === 30 &&
      fork.readUInt16BE(284) === 0xffff
    );
  } finally {
    await file.close();
  }
}

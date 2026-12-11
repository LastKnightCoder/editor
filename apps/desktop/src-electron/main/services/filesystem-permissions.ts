import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function supportsFileMode(directory: string): Promise<boolean> {
  if (process.platform === "win32") return false;
  const filename = path.join(directory, ".tau-permissions-" + randomUUID());
  const handle = await fs.open(filename, "wx", 0o600);
  try {
    // 只在自己新建的文件上探测；正式文件的权限错误仍由调用方上抛。
    for (const mode of [0o700, 0o600]) {
      try {
        await handle.chmod(mode);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"].includes(String(error.code))
        )
          return false;
        throw error;
      }
      if (((await handle.stat()).mode & 0o777) !== mode) return false;
    }
    return true;
  } finally {
    try {
      await handle.close();
    } finally {
      await fs.unlink(filename);
    }
  }
}

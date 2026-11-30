import fs from "node:fs/promises";
import path from "node:path";
import { resolveLibraryResourcePath, type LibraryResourceContext } from "@tau/shared/resource-path";
import { isMissingFile, LibraryStorageError } from "./error";
import { containsPath, writeJsonAtomically } from "./files";

/** 所有窗口共用主进程串行读改写，不能用各窗口读取的旧映射覆盖其他下载。 */
export class LibraryRemoteMap {
  private readonly pending = new Map<string, Promise<unknown>>();

  private async read(root: string): Promise<Record<string, string>> {
    let raw: string;
    try {
      raw = await fs.readFile(path.join(root, "remote_local_map.json"), "utf8");
    } catch (error) {
      if (isMissingFile(error)) return {};
      throw error;
    }
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.values(value).some(item => typeof item !== "string")
    )
      throw new LibraryStorageError("io", "远程资源映射损坏，已保留原文件");
    return value as Record<string, string>;
  }

  async cached(context: LibraryResourceContext, url: string): Promise<string | null> {
    const root = context.directory;
    await this.pending.get(root);
    const value = (await this.read(root))[url];
    if (!value) return null;
    const resolved = resolveLibraryResourcePath(value, context);
    if (!path.isAbsolute(resolved)) return null;
    const filename = path.resolve(resolved);
    if (!containsPath(path.join(root, "remote-resources"), filename)) return null;
    try {
      const [actual, base] = await Promise.all([
        fs.realpath(filename),
        fs.realpath(path.join(root, "remote-resources")),
      ]);
      return containsPath(base, actual) && (await fs.stat(actual)).isFile() ? filename : null;
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  private enqueue(root: string, update: () => Promise<void>): Promise<void> {
    const operation = (this.pending.get(root) ?? Promise.resolve())
      .catch(() => undefined)
      .then(update);
    this.pending.set(root, operation);
    void operation
      .finally(() => {
        if (this.pending.get(root) === operation) this.pending.delete(root);
      })
      .catch(() => undefined);
    return operation;
  }

  remember(root: string, url: string, filename: string, check: () => void): Promise<void> {
    return this.enqueue(root, async () => {
      check();
      if (
        !/^https?:\/\//i.test(url) ||
        !containsPath(path.join(root, "remote-resources"), filename)
      )
        throw new LibraryStorageError("invalid-path", "缓存文件不属于本库的远程资源目录");
      const [actual, base] = await Promise.all([
        fs.realpath(filename),
        fs.realpath(path.join(root, "remote-resources")),
      ]);
      if (!containsPath(base, actual) || !(await fs.stat(actual)).isFile())
        throw new LibraryStorageError("invalid-path", "远程资源缓存不是可用的本库文件");
      const mapping = await this.read(root);
      const next = Object.fromEntries([...Object.entries(mapping), [url, filename]]);
      check();
      await writeJsonAtomically(path.join(root, "remote_local_map.json"), next);
    });
  }

  forget(
    context: LibraryResourceContext,
    url: string,
    filename: string,
    check: () => void
  ): Promise<void> {
    const root = context.directory;
    return this.enqueue(root, async () => {
      check();
      const mapping = await this.read(root);
      const value = mapping[url];
      if (
        !value ||
        path.relative(
          resolveLibraryResourcePath(value, context),
          resolveLibraryResourcePath(filename, context)
        ) !== ""
      )
        return;
      delete mapping[url];
      check();
      await writeJsonAtomically(path.join(root, "remote_local_map.json"), mapping);
    });
  }
}

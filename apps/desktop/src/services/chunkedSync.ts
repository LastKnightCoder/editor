import { invoke } from "@/electron";
import { withModule } from "@/commands/module-init";
import { bindDatabaseCommands } from "@/services/command-context";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
function fileCall<T>(channel: string, ...args: unknown[]): Promise<T> {
  return withModule("file", () => invoke<T>(channel, ...args));
}
import {
  CHUNK_BYTES,
  uploadChunkedFile,
  downloadChunkedFile,
  type ChunkDownloadOptions,
  type ChunkManifest,
  type ObjectStorage,
} from "@tau/db-schema/sync-protocol";
export const chunkDigest = async (bytes: Uint8Array) => {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
  return [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
};
export async function uploadChunkedPath(
  store: ObjectStorage,
  object: string,
  filePath: string,
  name: string,
  onChunk?: (bytes: number) => void,
  previousManifest?: ChunkManifest
) {
  const size = await fileCall<number>("sync:file-size", filePath);
  return uploadChunkedFile(
    store,
    object,
    name,
    {
      size,
      read: (offset, length) => fileCall<Uint8Array>("sync:file-read", filePath, offset, length),
      assertUnchanged: async () => {
        if ((await fileCall<number>("sync:file-size", filePath)) !== size)
          throw new Error("同步期间本地文件已变化");
      },
    },
    chunkDigest,
    undefined,
    onChunk,
    previousManifest
  );
}
export async function downloadChunkedPath(
  store: Pick<ObjectStorage, "downloadFile">,
  object: string,
  target: string,
  options: Pick<ChunkDownloadOptions, "expectedName" | "onProgress" | "manifest"> & {
    localPath?: string;
  } = {}
) {
  await fileCall("sync:file-write", target, 0, new Uint8Array());
  return downloadChunkedFile(
    store,
    object,
    (bytes, offset) => fileCall<void>("sync:file-write", target, offset, bytes),
    chunkDigest,
    undefined,
    {
      expectedName: options.expectedName,
      manifest: options.manifest,
      onProgress: options.onProgress,
      readLocalChunk: options.localPath
        ? (offset, length) =>
            fileCall<Uint8Array | null>("sync:file-read-local", options.localPath, offset, length)
        : undefined,
    }
  );
}

export const syncFileSize = (filePath: string) => fileCall<number>("sync:file-size", filePath);

export const copySyncFile = (source: string, target: string) =>
  fileCall<void>("sync:file-copy", source, target);

export async function writeBlobToLocalFile(
  target: string,
  blob: Blob,
  context: LibraryFileContext
) {
  const call = bindDatabaseCommands({ invoke }, context).invoke;
  await withModule("file", async () => {
    try {
      await call("sync:file-write", target, 0, new Uint8Array());
      for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
        const bytes = new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
        await call("sync:file-write", target, offset, bytes);
      }
    } catch (error) {
      await call("remove-file", target).catch(cleanup =>
        console.warn("资源暂存文件清理失败", cleanup)
      );
      throw error;
    }
  });
}

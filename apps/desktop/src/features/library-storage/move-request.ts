import type { LibraryLocation, LibraryMoveState } from "@/commands/contracts/library-storage";
import { moveLibraryDirectory } from "@/commands/library-storage";
import { libraryDisplayName } from "./move-state";

/** 本库尚未处理的内容修改提案与检查点，迁移时一并带走。 */
async function recoveryCacheFilesOf(name: string): Promise<string[]> {
  const { useContentEditReviewStore, ensureContentEditReviewReady } =
    await import("@/services/content-editing/proposal-store");
  await ensureContentEditReviewReady();
  const review = useContentEditReviewStore.getState();
  const sameLibrary = (databaseName: string | undefined) =>
    !databaseName || libraryDisplayName(databaseName) === libraryDisplayName(name);
  return [
    ...new Set([
      ...Object.values(review.proposals)
        .filter(item => sameLibrary(item.databaseName))
        .map(item => "cache/" + item.proposalFilePath),
      ...Object.values(review.checkpoints)
        .filter(item => sameLibrary(item.databaseName))
        .map(item => "cache/" + item.filePath),
    ]),
  ]
    .filter(filename =>
      /^cache\/content-edit\/(?:proposals|checkpoints)\/[A-Za-z\d_.-]+\.json$/.test(filename)
    )
    .sort();
}

/** 严格保存所有窗口后重启；成功时应用会退出，函数不会正常返回界面。 */
export async function scheduleLibraryMove(
  location: LibraryLocation,
  target: string
): Promise<void> {
  await moveLibraryDirectory({
    id: crypto.randomUUID(),
    name: location.name,
    locationId: location.locationId,
    target,
    recoveryCacheFiles: await recoveryCacheFilesOf(location.name),
  });
}

/** 沿用上次的请求重试：已校验的文件不会重复复制，已切换时只完成剩余步骤。 */
export async function retryLibraryMove(previous: LibraryMoveState): Promise<void> {
  const files = await recoveryCacheFilesOf(previous.request.name);
  await moveLibraryDirectory({
    ...previous.request,
    recoveryCacheFiles: [
      ...new Set([...(previous.request.recoveryCacheFiles ?? []), ...files]),
    ].sort(),
  });
}

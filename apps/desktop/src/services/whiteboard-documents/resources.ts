import { prepareWhiteboardDocumentResource } from "@/commands/whiteboard-document";
import { uploadResource } from "@/hooks/useUploadResource";
import type { WhiteboardDocumentClient } from "./client";

export async function uploadWhiteboardResource(
  client: Pick<WhiteboardDocumentClient, "leaseId" | "isDisposed" | "needsReopen" | "getSnapshot">,
  file: File,
  options: { preserveOriginal?: boolean } = {}
) {
  const leaseId = client.leaseId;
  if (!leaseId) throw new Error("白板会话已关闭");
  const check = () => {
    const state = client.getSnapshot();
    if (
      client.leaseId !== leaseId ||
      client.isDisposed ||
      client.needsReopen ||
      state.frozen ||
      state.phase === "error"
    )
      throw new Error("白板资源当前不可写");
  };
  check();
  const saved = await uploadResource(file, undefined, undefined, {
    compress: options.preserveOriginal ? false : undefined,
  });
  check();
  const reference = await prepareWhiteboardDocumentResource(leaseId, saved);
  check();
  return reference;
}

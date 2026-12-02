import type { Descendant } from "slate";
import { createTaskIdPatcher } from "@tau/editor/extensions/list/task-ids";
import { dfs } from "./helper";

/** 新建或扫描得到的独立正文先补任务身份，后续回填不再依赖视图自愈。 */
export function ensureNewContentTaskIds(content: Descendant[]): void {
  const patchTaskId = createTaskIdPatcher();
  dfs(content, node => {
    if (node.type !== "check-list-item") return;
    const patch = patchTaskId(
      { ...node },
      {
        identityKey:
          "collabId" in node && typeof node.collabId === "string" ? node.collabId : undefined,
      }
    );
    if (patch) Object.assign(node, patch);
  });
}

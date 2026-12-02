import { Node } from "slate";
import { isVideoSourceRef, videoSourceKey } from "@/types/video-source";

const cache = new WeakMap<readonly Node[], { keys: string; unlinked: boolean }>();

/** 同一次不可变正文投影只扫描一次，所有引用节点共用结果。 */
export function documentVideoSources(children: readonly Node[]) {
  const cached = cache.get(children);
  if (cached !== undefined) return cached;
  const keys = new Set<string>();
  let unlinked = false;
  for (const [node] of Node.nodes({ children } as Node)) {
    if (!("type" in node) || (node.type !== "video-timestamp" && node.type !== "video-screenshot"))
      continue;
    if ("source" in node && isVideoSourceRef(node.source)) keys.add(videoSourceKey(node.source));
    else unlinked = true;
  }
  const value = { keys: [...keys].join("|"), unlinked };
  cache.set(children, value);
  return value;
}

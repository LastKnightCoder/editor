import { useEffect, useState } from "react";
import { getVLResourceOutlines } from "@/commands/vibe-learning";
import { on, off } from "@/electron";
import type { VLResourceOutlineItem } from "@/types/vibe-learning";

/**
 * 读取单份资料的目录大纲（主要用于音视频时间轴分段；文档类直接从已载入的 Slate 标题节点提取）。
 * 结果按库名、项目 ID 与资料 ID 严格隔离，避免切资料时显示旧大纲。
 */
export function useResourceOutline(params: {
  mainDbName: string;
  projectId: number;
  resourceId: number;
  enabled: boolean;
}): { outline: VLResourceOutlineItem | null; loading: boolean } {
  const { mainDbName, projectId, resourceId, enabled } = params;
  const database = mainDbName.replace(/\.db$/, "");
  const key = `${database}:${projectId}:${resourceId}`;

  const [state, setState] = useState<{
    key: string;
    outline: VLResourceOutlineItem | null;
    loading: boolean;
  }>({ key: "", outline: null, loading: false });

  useEffect(() => {
    if (!enabled || !database || !projectId || !resourceId) {
      setState({ key: "", outline: null, loading: false });
      return;
    }

    let cancelled = false;
    let requestSeq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const load = async () => {
      const request = ++requestSeq;
      setState(prev => ({
        key,
        outline: prev.key === key ? prev.outline : null,
        loading: true,
      }));
      try {
        let outline: VLResourceOutlineItem | null = null;
        let startSection = 0;
        while (!cancelled && request === requestSeq) {
          const result = await getVLResourceOutlines({
            mainDbName: database,
            projectId,
            resourceIds: [resourceId],
            maxDepth: 4,
            maxSections: 120,
            startSection,
          });
          if (cancelled || request !== requestSeq) return;
          if (!result.success) throw new Error(result.error || "获取资料目录失败");
          const page = result.resources.find(item => item.resourceId === resourceId);
          if (!page) {
            if (outline) throw new Error("资料目录在分页期间已变化");
            break;
          }
          if (
            outline &&
            (page.totalChars !== outline.totalChars || page.totalLines !== outline.totalLines)
          )
            throw new Error("资料目录在分页期间已变化");
          outline = outline ? { ...page, sections: [...outline.sections, ...page.sections] } : page;
          if (page.nextSection === undefined) break;
          if (!Number.isInteger(page.nextSection) || page.nextSection <= startSection)
            throw new Error("资料目录分页游标无效");
          startSection = page.nextSection;
        }
        if (!cancelled && request === requestSeq) {
          setState({ key, outline, loading: false });
        }
      } catch (error) {
        if (!cancelled && request === requestSeq) {
          console.warn("[Notebook] 获取资料目录失败", error);
          setState({ key, outline: null, loading: false });
        }
      }
    };

    const updated = (
      _event: unknown,
      payload?: { mainDbName?: string; projectId?: number; resourceId?: number }
    ) => {
      if (
        payload?.projectId !== projectId ||
        (payload.resourceId !== undefined && payload.resourceId !== resourceId) ||
        (payload.mainDbName && payload.mainDbName.replace(/\.db$/, "") !== database)
      )
        return;
      requestSeq += 1;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!cancelled) void load();
      }, 120);
    };

    on("vibe-learning-resource-updated", updated);
    void load();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      off("vibe-learning-resource-updated", updated);
    };
  }, [database, projectId, resourceId, enabled, key]);

  if (!enabled || state.key !== key) {
    return { outline: null, loading: enabled };
  }
  return { outline: state.outline, loading: state.loading };
}

import { projectsTranslator } from "@/features/projects/i18n";
import { useMemoizedFn } from "ahooks";
import { useMemo } from "react";
import { createEmptyVideoNote } from "@/commands";
import { CreateProjectItem, EProjectItemType, type ProjectItem as IProjectItem } from "@/types";
import { ModalKey } from "../constants/modalKeys";
import type {
  OnlineVideoBatchTarget,
  OnlineVideoSelection,
} from "@/components/OnlineVideoSelectModal";
import { buildOnlineVideoMeta } from "@/types/online-video";
import type { RemoteVideoSelectResult } from "@/components/RemoteVideoSelectModal";
import { toast } from "@tau/ui";

/**
 * 视频添加策略接口
 */
export interface VideoAddStrategy {
  /** 添加到当前位置并返回新建项；quiet 时不跳转（批量添加先建合集文档用） */
  addProjectItem: (
    createItem: CreateProjectItem,
    options?: { quiet?: boolean }
  ) => Promise<IProjectItem | null>;
  /** 添加到已有项之下（批量添加的视频笔记挂在合集文档下） */
  addChildItem: (
    parentId: number,
    createItem: CreateProjectItem,
    beforeId?: number
  ) => Promise<IProjectItem>;
}

/**
 * 子项目添加策略的配置
 */
export interface ChildVideoStrategyConfig {
  projectItem: IProjectItem | undefined;
  projectId: number | undefined;
  addChildProjectItem: (
    parentId: number,
    createItem: CreateProjectItem,
    beforeId?: number
  ) => Promise<[IProjectItem | null, IProjectItem | null]>;
  setProjectItem: (projectItem: IProjectItem) => void;
  projectItemEventBus: {
    publishProjectItemEvent: (event: string, item: IProjectItem) => void;
  };
}

export interface UseVideoHandlersOptions {
  closeModal: (key: ModalKey) => void;
  strategy: VideoAddStrategy;
}

/**
 * 创建子项目添加策略
 */
export const createChildVideoStrategy = (config: ChildVideoStrategyConfig): VideoAddStrategy => ({
  addProjectItem: async (createItem: CreateProjectItem) => {
    if (!config.projectItem || !config.projectId) {
      toast.error(t("loading.document"));
      return null;
    }

    const [parentProjectItem, created] = await config.addChildProjectItem(
      config.projectItem.id,
      createItem
    );

    if (parentProjectItem) {
      config.setProjectItem(parentProjectItem);
      config.projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
    }
    return created;
  },
  addChildItem: async (parentId: number, createItem: CreateProjectItem, beforeId?: number) => {
    const [parentProjectItem, created] = await config.addChildProjectItem(
      parentId,
      createItem,
      beforeId
    );
    if (!created) throw new Error(t("video.createFailed"));
    if (parentProjectItem)
      config.projectItemEventBus.publishProjectItemEvent("project-item:updated", parentProjectItem);
    return created;
  },
});

/**
 * 视频处理相关的共享 hook
 * 使用策略模式处理根项目和子项目的添加逻辑
 */
export const useVideoHandlers = (options: UseVideoHandlersOptions) => {
  const { closeModal, strategy } = options;

  /**
   * 处理视频插件视频添加
   */
  const handleOnlineVideoConfirm = useMemoizedFn(async (result: OnlineVideoSelection) => {
    try {
      const createProjectItem = await createOnlineVideoNoteItem(result);
      if (!createProjectItem) {
        toast.error(t("video.createFailed"));
        return;
      }
      await strategy.addProjectItem(createProjectItem);
      closeModal(ModalKey.OnlineVideo);
      toast.success(t("video.added"));
    } catch (error) {
      console.error("添加插件视频失败:", error);
      toast.error(t("video.addFailed"));
    }
  });

  /** 批量添加：先在当前位置建一个以列表命名的文档，视频笔记按顺序挂在它下面。 */
  const onlineVideoBatch = useMemo<OnlineVideoBatchTarget>(
    () => ({
      start: async list => {
        const folder = await strategy.addProjectItem(
          {
            title: list.title,
            content: [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
            children: [],
            refType: "",
            refId: 0,
            projectItemType: EProjectItemType.Document,
            count: 0,
            whiteboardContentId: 0,
          },
          { quiet: true }
        );
        if (!folder) throw new Error(t("video.addFailed"));
        const children = new Map<number, number>();
        return async (selection, index) => {
          const createProjectItem = await createOnlineVideoNoteItem(selection);
          if (!createProjectItem) throw new Error(t("video.createFailed"));
          const next = [...children.keys()].filter(key => key > index).sort((a, b) => a - b)[0];
          const created = await strategy.addChildItem(
            folder.id,
            createProjectItem,
            children.get(next)
          );
          children.set(index, created.id);
        };
      },
      finish: added => {
        closeModal(ModalKey.OnlineVideo);
        if (added) toast.success(t("video.batchAdded", { count: added }));
      },
    }),
    [closeModal, strategy]
  );

  /**
   * 处理远程视频添加
   */
  const handleRemoteVideoConfirm = useMemoizedFn(async (result: RemoteVideoSelectResult) => {
    try {
      const item = await createEmptyVideoNote({
        type: "remote",
        url: result.url,
      });

      if (!item) {
        toast.error(t("video.createFailed"));
        return;
      }

      const createProjectItem: CreateProjectItem = {
        title: `在线视频 - ${result.url}`,
        content: [],
        children: [],
        refType: "video-note",
        refId: item.id,
        projectItemType: EProjectItemType.VideoNote,
        count: 0,
        whiteboardContentId: 0,
      };

      await strategy.addProjectItem(createProjectItem);
      closeModal(ModalKey.WebVideo);
      toast.success(t("video.remoteAdded"));
    } catch (error) {
      console.error("添加远程视频失败:", error);
      toast.error(t("video.remoteFailed"));
    }
  });

  return {
    handleOnlineVideoConfirm,
    onlineVideoBatch,
    handleRemoteVideoConfirm,
  };
};

const t = projectsTranslator.t;

async function createOnlineVideoNoteItem(
  result: OnlineVideoSelection
): Promise<CreateProjectItem | null> {
  const item = await createEmptyVideoNote(
    buildOnlineVideoMeta(result.providerId, result.ref, result.title, result.cover)
  );
  if (!item) return null;
  return {
    title: result.title || `${result.providerName} 视频`,
    content: [],
    children: [],
    refType: "video-note",
    refId: item.id,
    projectItemType: EProjectItemType.VideoNote,
    count: 0,
    whiteboardContentId: 0,
  };
}

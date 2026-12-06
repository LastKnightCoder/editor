import { projectsTranslator } from "@/features/projects/i18n";
import { useMemoizedFn } from "ahooks";
import { createEmptyVideoNote } from "@/commands";
import { CreateProjectItem, EProjectItemType, type ProjectItem as IProjectItem } from "@/types";
import { ModalKey } from "../constants/modalKeys";
import type { OnlineVideoPickerResult } from "@/components/OnlineVideoSelectModal";
import { addOnlineProjectMedia } from "@/services/online-media-project";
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
  addOnlineMedia(result: OnlineVideoPickerResult): Promise<void>;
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
  addOnlineMedia: async result => {
    if (!config.projectItem || !config.projectId) throw new Error(t("loading.document"));
    const created = await addOnlineProjectMedia(
      "video",
      result,
      config.projectId,
      config.projectItem.id
    );
    if (created.parent) {
      config.setProjectItem(created.parent);
      config.projectItemEventBus.publishProjectItemEvent("project-item:updated", created.parent);
    }
  },
});

/**
 * 视频处理相关的共享 hook
 * 使用策略模式处理根项目和子项目的添加逻辑
 */
export const useVideoHandlers = (options: UseVideoHandlersOptions) => {
  const { closeModal, strategy } = options;

  /**
   * 处理视频插件选片提交：单项直接添加，多项有分组标题时先建父文档再按序挂载。
   */
  const handleOnlineVideoConfirm = useMemoizedFn(async (result: OnlineVideoPickerResult) => {
    try {
      await strategy.addOnlineMedia(result);
      closeModal(ModalKey.OnlineVideo);
      toast.success(
        result.items.length === 1
          ? t("video.added")
          : t("video.batchAdded", { count: result.items.length })
      );
    } catch (error) {
      console.error("添加插件视频失败:", error);
      toast.error(t("video.addFailed"));
      throw error;
    }
  });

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
    handleRemoteVideoConfirm,
  };
};

const t = projectsTranslator.t;

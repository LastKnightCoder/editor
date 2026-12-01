/**
 * Desktop 各编辑器服务的实现（Electron 环境）。
 * 经 editorRegistry.ts 组合注册后由编辑器消费，实现间不感知注册机制。
 */
import { type FileService, type ResourceService } from "@tau/shared/host-services";

import { type EditorSlots } from "@tau/editor/extensions/media/services";
import { selectFile, readTextFile, getHomeDir, convertFileSrc } from "@/commands/file";

// Slot 组件
import LocalImage from "@/components/LocalImage";
import LocalVideo from "@/components/LocalVideo";
import DesktopAudio from "@/components/DesktopAudio";

import { remoteResourceToLocal } from "@/utils";

import { uploadResource as uploadResourceCommand } from "@/hooks/useUploadResource";
import { resolveLocalMediaPath } from "@/utils/localMediaPath";

let cachedHomeDir: string | null = null;
void getHomeDir()
  .then(dir => {
    cachedHomeDir = dir;
  })
  .catch(() => {
    // Keep the existing cached value on error
  });

// ==================== Resource ====================

export const desktopResourceService: ResourceService = {
  upload: async (file: File) => {
    const url = await uploadResourceCommand(file);
    if (!url) {
      throw new Error("资源上传失败");
    }
    return url;
  },

  remoteResourceToLocal: async (url: string) => {
    return await remoteResourceToLocal(url);
  },
};

// ==================== File ====================

export const desktopFileService: FileService = {
  select: async options => {
    return await selectFile(options);
  },

  readText: async (filePath: string) => {
    return await readTextFile(filePath);
  },

  getBaseName: (filePath: string) => {
    // Synchronous basename extraction
    const parts = filePath.replace(/\\/g, "/").split("/");
    return parts[parts.length - 1] || "";
  },

  getHomeDir: async () => {
    return cachedHomeDir || process.env.HOME || process.env.USERPROFILE || "";
  },

  convertFileSrc: (filePath: string) => {
    return convertFileSrc(filePath);
  },
  resolveLocalPath: resolveLocalMediaPath,
};

// ==================== UI Slots ====================

export const desktopEditorSlots: EditorSlots = {
  // 组件与编辑器服务存在循环依赖，消费时再读取，避免分包初始化时固化 undefined。
  get Image() {
    return LocalImage;
  },
  get Video() {
    return LocalVideo;
  },
  get Audio() {
    return DesktopAudio;
  },
};

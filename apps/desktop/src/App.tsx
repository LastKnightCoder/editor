import { RemoteVideoFailure } from "../shared/remote-video-failure";
import { remoteVideoFailureText } from "@/services/remote-video-failure.binding";
import { connectDesktopI18n } from "./app/i18n/connect";
import { PluginEnvironmentProvider } from "@tau/plugins/environment-host";
import { desktopPluginEnvironment } from "@/app/plugins/environment";
import { useState, useEffect, useMemo } from "react";
import { toast } from "@tau/ui";
import { RouterProvider } from "react-router-dom";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import {
  EditDatabaseDepsProvider,
  RemoteVideoDepsProvider,
  type UseEditDatabaseDeps,
  type UseRemoteVideoDeps,
} from "@tau/shared";

import useSyncFont from "@/hooks/useSyncFont.ts";
import { useSyncPageMargin } from "@/hooks/usePageMargin";
import useSearchWarmUp from "@/hooks/useSearchWarmUp";
import { useItemUpdateListener } from "@/hooks/useItemUpdateListener";
import useArticleDeletedCleanup from "@/hooks/useArticleDeletedCleanup";
import useSyncSetting from "@/hooks/useSyncSetting";
import { useInitChatData } from "@/hooks/useInitChatData";
import { WindowFocusContext } from "@/hooks/useWindowFocus";
import AutoSyncManager from "@/components/AutoSyncManager";
import { MediaModalHost } from "@/editor-providers/mediaModalHost";
import ConversationFlashcardModal from "@/features/flashcards/components/ConversationFlashcardDialog";
import GlobalFindBar from "@/components/GlobalFindBar";
import { DocumentExitDialog } from "@/app/DocumentExitDialog";

import { on, off } from "@/electron";
import { platform } from "@/platform";
import {
  convertFileSrc,
  getDataTableDetail,
  updateDataTable,
  updateDataTableChanges,
  updateDataTableView,
  createDataTableView,
  deleteDataTableView,
  setActiveDataTableView,
  reorderDataTableViews,
} from "@/commands";
import {
  downloadRemoteVideoWithProgress,
  getRemoteVideoCacheStatus,
} from "@/commands/remote-video-cache";

import { router } from "@/router.tsx";

const Application = () => {
  useEffect(() => connectDesktopI18n(), []);
  useEffect(() => desktopPluginEnvironment.connect(), []);
  useSyncSetting();
  useItemUpdateListener();
  useArticleDeletedCleanup();
  useSyncFont();
  useSyncPageMargin();
  useSearchWarmUp();
  useInitChatData(); // 全局初始化聊天数据

  const [isFocused, setIsFocused] = useState(true);

  const editDatabaseDeps: UseEditDatabaseDeps = useMemo(
    () => ({
      getDataTableDetail,
      updateDataTable,
      updateDataTableChanges,
      updateDataTableView,
      createDataTableView,
      deleteDataTableView,
      setActiveDataTableView: async (tableId, viewId) => {
        const result = await setActiveDataTableView(tableId, viewId);
        return result !== null;
      },
      reorderDataTableViews,
    }),
    []
  );

  const remoteVideoDeps: UseRemoteVideoDeps = useMemo(
    () => ({
      cacheVideo: async (options, onProgress) => {
        const result = await downloadRemoteVideoWithProgress(
          { url: options.url, fileName: options.fileName },
          onProgress
            ? progress => {
                onProgress({ ...progress });
              }
            : undefined
        );
        const localUrl = await convertFileSrc(result.localPath);
        return {
          localUrl,
          fileSize: result.fileSize,
          cached: result.cached,
        };
      },
      getCacheStatus: async url => {
        const status = await getRemoteVideoCacheStatus(url);
        if (!status) return null;
        return {
          cached: status.cached,
          // hook 把 localPath 直接当播放地址用，须转换成 webview 可加载 URL
          localPath: status.localPath ? await convertFileSrc(status.localPath) : undefined,
          fileSize: status.fileSize,
        };
      },
      showError: msg => toast.error(msg),
      errorText: error =>
        error instanceof RemoteVideoFailure ? remoteVideoFailureText(error) : undefined,
      isRemoteUrl: url => url.startsWith("http://") || url.startsWith("https://"),
    }),
    []
  );

  useEffect(() => {
    return platform.window.onFocusChange(setIsFocused);
  }, []);

  useEffect(() => {
    const handleVideoNoteDeleted = ({ videoNoteId }: { videoNoteId?: number }) => {
      if (!videoNoteId) {
        return;
      }
      try {
        localStorage.removeItem(`video_note_subtitle_mounted_${videoNoteId}`);
      } catch (error) {
        console.warn("清理视频字幕挂载状态失败:", error);
      }
    };

    on("video-note:deleted", handleVideoNoteDeleted);
    return () => {
      off("video-note:deleted", handleVideoNoteDeleted);
    };
  }, []);

  return (
    <PluginEnvironmentProvider source={desktopPluginEnvironment}>
      <WindowFocusContext.Provider value={isFocused}>
        <RemoteVideoDepsProvider deps={remoteVideoDeps}>
          <EditDatabaseDepsProvider deps={editDatabaseDeps}>
            <div
              style={{
                height: "100%",
                fontSize: "var(--font-size)",
                color: "var(--tau-ink-1)",
              }}
            >
              <AutoSyncManager />
              <DocumentExitDialog />
              <MediaModalHost />
              <ConversationFlashcardModal />
              <DndProvider backend={HTML5Backend}>
                <GlobalFindBar />
                <RouterProvider router={router} />
              </DndProvider>
            </div>
          </EditDatabaseDepsProvider>
        </RemoteVideoDepsProvider>
      </WindowFocusContext.Provider>
    </PluginEnvironmentProvider>
  );
};

export default Application;

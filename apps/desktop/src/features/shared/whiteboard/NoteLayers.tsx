import { useVideoSurfaceI18n } from "@/services/video-surface.i18n";
import { videoSurfaceT } from "@/services/video-surface.binding";
import { IResourceService } from "@tau/shared/host-services";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocalStorageState, useMemoizedFn } from "ahooks";
import { ConfirmDialog, Drawer, Loading, toast, useRetainedValue } from "@tau/ui";
import {
  useBoard,
  BoardUtil,
  PathUtil,
  type BoardElement,
  type MindNodeElement,
  type VideoElement,
  type BoardDeletionRequest,
  type BoardDeletionContinuation,
} from "@tau/whiteboard";
import NotePanel from "./components/NotePanel";
import { AudioNoteDrawer } from "./AudioNoteDrawer";
import {
  decrementContentRefCount as baseDecrementContentRefCount,
  incrementContentRefCount as baseIncrementContentRefCount,
} from "@/commands/content";
import {
  createEmptyVideoNote as baseCreateEmptyVideoNote,
  getVideoNoteById as baseGetVideoNoteById,
} from "@/commands";
import type { VideoMetaInfo } from "@/types";
import useSettingStore from "@/stores/useSettingStore";
import { bindDatabaseCommands, getDatabaseConnection } from "@/services/command-context";
import { unlinkMindNote } from "./unlinkMindNote";
import { usePageOptional } from "@/page/PageProvider";
import { VideoElementDeleteDialog } from "@/features/video-note-share/components/VideoElementDeleteDialog";
import { subscribeVideoNoteOpen, takeVideoNoteOpen } from "@/editor-extensions/video-ref/locator";

// 视频笔记页连带编辑器与对话，打开抽屉时再加载
const VideoNoteView = lazy(
  () => import("@/features/projects/components/ProjectView/VideoNoteView")
);

/** 抽屉标题：在线视频用插件给的标题，否则取文件名 */
const videoTitleOf = (element: VideoElement) => {
  const metaTitle = element.metaInfo && "title" in element.metaInfo ? element.metaInfo.title : "";
  if (typeof metaTitle === "string" && metaTitle) return metaTitle;
  try {
    return decodeURIComponent(element.src.split(/[?#]/)[0].split(/[\\/]/).pop() || "");
  } catch {
    return element.src;
  }
};

const isRemoteHttpUrl = (src: string) => {
  if (!/^https?:\/\//i.test(src)) {
    return false;
  }
  return !/^https?:\/\/localhost/i.test(src);
};

const getVideoNoteMetaInfo = (element: VideoElement): VideoMetaInfo => {
  if (element.metaInfo?.type === "local") {
    return {
      type: "local",
      filePath: element.metaInfo.filePath || element.src,
    };
  }

  if (element.metaInfo) {
    return element.metaInfo;
  }

  if (isRemoteHttpUrl(element.src)) {
    return {
      type: "remote",
      url: element.src,
    };
  }

  return {
    type: "local",
    filePath: element.src,
  };
};

export function NoteLayers() {
  const { t } = useVideoSurfaceI18n();
  const board = useBoard();
  const params = usePageOptional()?.navigator.current()?.params;
  const videoElementId =
    typeof params?.videoElementId === "string" ? params.videoElementId : undefined;
  const videoNoteItemId =
    typeof params?.videoNoteItemId === "number" ? params.videoNoteItemId : undefined;
  const [databaseName] = useState(() => useSettingStore.getState().setting.database.active);
  const [connectionId] = useState(() => getDatabaseConnection(databaseName)?.connectionId);
  const isCurrent = useCallback(
    () =>
      useSettingStore.getState().setting.database.active === databaseName &&
      getDatabaseConnection(databaseName)?.connectionId === connectionId,
    [databaseName, connectionId]
  );
  const {
    decrementContentRefCount,
    incrementContentRefCount,
    createEmptyVideoNote,
    getVideoNoteById,
  } = useMemo(
    () =>
      bindDatabaseCommands(
        {
          decrementContentRefCount: baseDecrementContentRefCount,
          incrementContentRefCount: baseIncrementContentRefCount,
          createEmptyVideoNote: baseCreateEmptyVideoNote,
          getVideoNoteById: baseGetVideoNoteById,
        },
        { databaseName, connectionId }
      ),
    [databaseName, connectionId]
  );

  const [activeNoteId, setActiveNoteId] = useState<number | null>(null);
  const [activeNoteTitle, setActiveNoteTitle] = useState<string | null>(null);
  const [activeVideoNote, setActiveVideoNote] = useState<{
    videoNoteId: number;
    elementId: string;
    title: string;
  } | null>(null);
  const [activeVideoElement, setActiveVideoElement] = useState<HTMLVideoElement | null>(null);
  // 视频笔记抽屉退场期间保留最后一条，内容不在滑出途中消失
  const shownVideoNote = useRetainedValue(activeVideoNote);
  const videoElementRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const creatingVideoNoteRefs = useRef<Map<string, Promise<number | null>>>(new Map());
  const activeNoteIdRef = useRef<number | null>(null);
  useEffect(() => {
    activeNoteIdRef.current = activeNoteId;
  }, [activeNoteId]);
  const [videoNotePanelWidth, setVideoNotePanelWidth] = useLocalStorageState<number>(
    "whiteboard-video-note-panel-width",
    {
      defaultValue: 420,
    }
  );
  // 取消关联笔记的二次确认（ConfirmDialog；原 antd modal.confirm）
  const [unlinkNodeId, setUnlinkNodeId] = useState<string | null>(null);
  const [videoDeletion, setVideoDeletion] = useState<
    (BoardDeletionContinuation & { ids: number[] }) | null
  >(null);
  const deleteContinuation = useRef<BoardDeletionContinuation | null>(null);
  useEffect(() => {
    const requestDelete = (request: BoardDeletionRequest) => {
      if (!isCurrent()) return;
      const ids = new Set<number>();
      const visit = (element: BoardElement) => {
        if (element.type === "video") {
          const id = (element as VideoElement).videoNoteId;
          if (id) ids.add(id);
        }
        element.children?.forEach(visit);
      };
      for (const id of request.ids) {
        const element = BoardUtil.getElementById(board, id);
        if (element) visit(element);
      }
      if (!ids.size) return;
      deleteContinuation.current?.cancel();
      const continuation = request.defer();
      deleteContinuation.current = continuation;
      setVideoDeletion({ ...continuation, ids: [...ids] });
    };
    board.on("element:delete-request", requestDelete);
    return () => {
      board.off("element:delete-request", requestDelete);
      deleteContinuation.current?.cancel();
      deleteContinuation.current = null;
      setVideoDeletion(null);
    };
  }, [board, isCurrent]);

  // 监听打开笔记事件（入口在元素树右键与思维导图属性条 / 右键菜单，只开不关，关闭走抽屉自身）
  useEffect(() => {
    const handleOpenNote = (contentId: number, contentTitle: string) => {
      if (!isCurrent()) return;
      setActiveNoteId(contentId);
      setActiveVideoNote(null);
      setActiveNoteTitle(contentTitle);
    };
    board.on("tau.note.open", handleOpenNote);
    return () => {
      board.off("tau.note.open", handleOpenNote);
    };
  }, [board, isCurrent]);

  useEffect(() => {
    let openTicket = 0;
    const handleOpenVideoNote = async (element: VideoElement) => {
      const ticket = ++openTicket;
      if (!isCurrent()) return;
      const canSubmit = board.captureSubmission(element);
      try {
        const latestElement = BoardUtil.getElementById(board, element.id) as VideoElement | null;
        const targetElement = latestElement ?? element;
        let videoNoteId = targetElement.videoNoteId;

        if (videoNoteId) {
          const existing = await getVideoNoteById(videoNoteId);
          if (!isCurrent()) return;
          if (!existing) {
            videoNoteId = undefined;
          }
        }

        if (!videoNoteId) {
          let creating = creatingVideoNoteRefs.current.get(element.id);
          if (!creating) {
            creating = (async () => {
              const currentBeforeCreate = BoardUtil.getElementById(
                board,
                element.id
              ) as VideoElement | null;
              const currentVideoNoteId = currentBeforeCreate?.videoNoteId;
              if (currentVideoNoteId) {
                const existing = await getVideoNoteById(currentVideoNoteId);
                if (existing) {
                  return currentVideoNoteId;
                }
              }

              const meta = getVideoNoteMetaInfo(currentBeforeCreate ?? targetElement);
              if (
                meta.type === "local" &&
                typeof meta.filePath === "string" &&
                meta.filePath.startsWith("tau-collab-")
              ) {
                const resolve = board.getService(IResourceService).remoteResourceToLocal;
                if (!resolve) throw new Error("白板资源服务缺少本地化能力");
                meta.filePath = await resolve(meta.filePath);
              }
              if (!canSubmit()) return null;
              const created = await createEmptyVideoNote(meta);
              if (!isCurrent()) return null;
              if (!created) {
                return null;
              }

              const currentElement = BoardUtil.getElementById(
                board,
                element.id
              ) as VideoElement | null;
              const currentAfterCreateVideoNoteId = currentElement?.videoNoteId;
              if (currentAfterCreateVideoNoteId) {
                const existing = await getVideoNoteById(currentAfterCreateVideoNoteId);
                if (existing) {
                  return currentAfterCreateVideoNoteId;
                }
              }

              if (!canSubmit()) return null;
              const path = currentElement && PathUtil.getPathByElement(board, currentElement);
              const whiteboardDoc = getWhiteboardDocument(board);
              const linkEntity = whiteboardDoc?.linkEntity?.bind(whiteboardDoc);
              if (linkEntity) {
                if (!(await linkEntity(element.id, "video-note", created.id))) return null;
              } else if (path) {
                board.apply({
                  type: "set_node",
                  path,
                  properties: {
                    videoNoteId: currentElement.videoNoteId,
                  },
                  newProperties: {
                    videoNoteId: created.id,
                  },
                });
              }

              return created.id;
            })().finally(() => {
              creatingVideoNoteRefs.current.delete(element.id);
            });
            creatingVideoNoteRefs.current.set(element.id, creating);
          }

          const createdVideoNoteId = await creating;
          if (!createdVideoNoteId) {
            toast.error(videoSurfaceT("board.createFailed"));
            return;
          }
          videoNoteId = createdVideoNoteId;
        }

        if (board.isDestroyed || !canSubmit() || ticket !== openTicket) return;
        setActiveNoteId(null);
        setActiveNoteTitle(null);
        setActiveVideoNote({
          videoNoteId,
          elementId: element.id,
          title: videoTitleOf(element),
        });
        setActiveVideoElement(videoElementRefs.current.get(element.id) ?? null);
      } catch (error) {
        console.error("Open whiteboard video note failed:", error);
        toast.error(videoSurfaceT("board.openFailed"));
      }
    };

    const handleElementRemove = (removedElements: BoardElement[]) => {
      removedElements.forEach(element => {
        videoElementRefs.current.delete(element.id);
      });
      setActiveVideoNote(current => {
        if (current && removedElements.some(element => element.id === current.elementId)) {
          setActiveVideoElement(null);
          return null;
        }
        return current;
      });
    };

    const handleVideoElementRef = (payload: {
      elementId: string;
      video: HTMLVideoElement | null;
    }) => {
      if (payload.video) {
        videoElementRefs.current.set(payload.elementId, payload.video);
      } else {
        videoElementRefs.current.delete(payload.elementId);
      }
      setActiveVideoNote(current => {
        if (current?.elementId === payload.elementId) {
          setActiveVideoElement(payload.video);
        }
        return current;
      });
    };

    board.on("tau.video-note.open", handleOpenVideoNote);
    board.on("element:remove", handleElementRemove);
    board.on("tau.video-note.element-ref", handleVideoElementRef);
    let initialHandled = false;
    const openRequested = () => {
      const requested = takeVideoNoteOpen(
        id => BoardUtil.getElementById(board, id)?.type === "video"
      );
      const id = requested ?? (!initialHandled ? videoElementId : undefined);
      if (!id) return;
      const target = BoardUtil.getElementById(board, id);
      if (target?.type !== "video") return;
      initialHandled = true;
      void handleOpenVideoNote(target as VideoElement);
    };
    const unsubscribeOpen = subscribeVideoNoteOpen(openRequested);
    board.on("value:change", openRequested);
    openRequested();
    return () => {
      openTicket++;
      unsubscribeOpen();
      board.off("value:change", openRequested);
      board.off("tau.video-note.open", handleOpenVideoNote);
      board.off("element:remove", handleElementRemove);
      board.off("tau.video-note.element-ref", handleVideoElementRef);
    };
  }, [board, isCurrent, createEmptyVideoNote, getVideoNoteById, videoElementId]);

  // 监听取消关联笔记的二次确认
  useEffect(() => {
    const handleConfirmUnlinkNote = (nodeId: string) => {
      if (!isCurrent()) return;
      const node = BoardUtil.getElementById(board, nodeId) as MindNodeElement | null;
      if (!node?.contentId) return;
      setUnlinkNodeId(nodeId);
    };
    board.on("tau.mind.confirm-unlink-note", handleConfirmUnlinkNote);
    return () => {
      board.off("tau.mind.confirm-unlink-note", handleConfirmUnlinkNote);
    };
  }, [board, isCurrent]);

  const confirmUnlinkNote = useMemoizedFn(async () => {
    const elementId = unlinkNodeId;
    setUnlinkNodeId(null);
    if (!elementId || !isCurrent()) return;
    const unlinkContentId = await unlinkMindNote(board, elementId, {
      decrementContentRefCount,
      incrementContentRefCount,
    });
    if (unlinkContentId === null) return;
    // 若侧边栏正打开该笔记，则一并关闭
    if (activeNoteIdRef.current === unlinkContentId) {
      setActiveNoteId(null);
      setActiveNoteTitle(null);
    }
  });

  return (
    <>
      {" "}
      <NotePanel
        contentId={activeNoteId}
        contentTitle={activeNoteTitle ?? undefined}
        onClose={() => setActiveNoteId(null)}
      />
      {videoDeletion && (
        <VideoElementDeleteDialog
          ids={videoDeletion.ids}
          onCancel={() => {
            videoDeletion.cancel();
            deleteContinuation.current = null;
            setVideoDeletion(null);
          }}
          onConfirm={() => {
            videoDeletion.commit();
            deleteContinuation.current = null;
            setVideoDeletion(null);
          }}
        />
      )}
      <AudioNoteDrawer isCurrent={isCurrent} />
      <Drawer
        modal={false}
        open={activeVideoNote != null}
        onOpenChange={open => {
          if (open) return;
          setActiveVideoNote(null);
          setActiveVideoElement(null);
        }}
        label={t("board.video")}
        closeLabel={t("board.close")}
        width={videoNotePanelWidth || 420}
        onWidthChange={setVideoNotePanelWidth}
        minWidth={320}
        maxWidth={720}
        fill
        isolateKeyboard
        className="z-50 overflow-hidden"
      >
        {shownVideoNote && (
          <Suspense fallback={<Loading minHeight={0} />}>
            <VideoNoteView
              key={shownVideoNote.videoNoteId}
              videoNoteId={shownVideoNote.videoNoteId}
              embedded
              chatContextActive={activeVideoNote != null}
              embeddedTitle={shownVideoNote.title}
              initialNoteItemId={videoNoteItemId}
              externalVideoElement={activeVideoElement}
            />
          </Suspense>
        )}
      </Drawer>
      <ConfirmDialog
        open={unlinkNodeId !== null}
        onOpenChange={open => !open && setUnlinkNodeId(null)}
        danger
        title={t("board.unlinkTitle")}
        description={t("board.unlinkHint")}
        confirmText={t("board.unlink")}
        cancelText={t("board.cancel")}
        onConfirm={confirmUnlinkNote}
      />
    </>
  );
}

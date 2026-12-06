import { whiteboardAvT } from "../../av.binding";
import { whiteboardMedia } from "../../media";
import React, { useRef, useState, useEffect } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import OnlineVideoSelectModal, {
  type OnlineVideoPickerResult,
} from "@/components/OnlineVideoSelectModal";
import { buildOnlineVideoMeta } from "@/types/online-video";
import RemoteVideoSelectModal, {
  type RemoteVideoSelectResult,
} from "@/components/RemoteVideoSelectModal";
import { Board as Board } from "@tau/whiteboard";
import { VideoUtil } from "@tau/whiteboard";

interface VideoSelectorModalProps {
  open: boolean;
  onClose: () => void;
  board: Board;
  action?: string; // "local" | "url" | "source:<视频插件 ID>"
}

const VideoSelectorModal = ({ open, onClose, board, action }: VideoSelectorModalProps) => {
  const videoInputRef = useRef<HTMLInputElement>(null);

  // Modal states for different actions
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);

  // 根据 action 自动触发对应操作
  useEffect(() => {
    if (!open) return;

    switch (action) {
      case "local":
        videoInputRef.current?.click();
        break;
      case "url":
        setUrlModalOpen(true);
        break;
      default:
        if (action?.startsWith("source:")) setSourceId(action.slice("source:".length));
    }
  }, [open, action]);

  const resetState = useMemoizedFn(() => {
    setUrlModalOpen(false);
    setSourceId(null);
  });

  const handleClose = useMemoizedFn(() => {
    resetState();
    onClose();
  });

  // 取消系统文件选择时释放当前 open/action，避免再次点「本地上传」不触发 effect
  useEffect(() => {
    const input = videoInputRef.current;
    if (!input) return;
    input.addEventListener("cancel", handleClose);
    return () => input.removeEventListener("cancel", handleClose);
  }, [handleClose]);

  const handleAddVideo = useMemoizedFn(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file) {
      const toastId = toast.loading(() => whiteboardAvT("processing.video"));
      try {
        await VideoUtil.insertVideo(file, board, whiteboardMedia(board));
      } catch (error) {
        console.error("添加本地视频失败:", error);
        toast.error(whiteboardAvT("error.video"));
      } finally {
        toast.dismiss(toastId);
        handleClose();
      }
    } else {
      handleClose();
    }
  });

  const handleRemoteConfirm = useMemoizedFn(async (result: RemoteVideoSelectResult) => {
    try {
      await VideoUtil.insertVideoFromUrl(result.url, board);
      setUrlModalOpen(false);
      handleClose();
    } catch (error) {
      console.error("添加远程视频失败:", error);
      toast.error(whiteboardAvT("error.remoteVideo"));
    }
  });

  const handleOnlineConfirm = useMemoizedFn(async (result: OnlineVideoPickerResult) => {
    const selected = result.items[0];
    if (!selected) return;
    try {
      await VideoUtil.insertVideoFromMeta(
        board,
        buildOnlineVideoMeta(result.providerId, selected.ref, selected.title, selected.cover),
        selected.url ?? ""
      );
      handleClose();
    } catch (error) {
      console.error("添加插件视频失败:", error);
      toast.error(whiteboardAvT("error.video"));
      throw error;
    }
  });

  return (
    <>
      <input ref={videoInputRef} type="file" accept="video/*" hidden onChange={handleAddVideo} />

      {/* URL 输入弹窗 */}
      <RemoteVideoSelectModal
        open={urlModalOpen}
        onCancel={handleClose}
        onConfirm={handleRemoteConfirm}
      />

      {sourceId && (
        <OnlineVideoSelectModal
          providerId={sourceId}
          open
          multiple={false}
          onCancel={handleClose}
          onConfirm={handleOnlineConfirm}
        />
      )}
    </>
  );
};

export default VideoSelectorModal;

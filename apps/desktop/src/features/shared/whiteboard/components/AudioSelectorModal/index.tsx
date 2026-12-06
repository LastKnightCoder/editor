import { whiteboardAvT } from "../../av.binding";
import { whiteboardMedia } from "../../media";
import React, { useRef, useState, useEffect } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";
import RemoteAudioSelectModal from "@/components/RemoteAudioSelectModal";
import TTSGenerateModal from "@/components/TTSGenerateModal";
import OnlineAudioSelectModal, {
  type OnlineAudioPickerResult,
} from "@/components/OnlineAudioSelectModal";
import { buildOnlineAudioMeta } from "@/types/online-audio";
import { Board as Board } from "@tau/whiteboard";
import { AudioUtil } from "@tau/whiteboard";

interface AudioSelectorModalProps {
  open: boolean;
  onClose: () => void;
  board: Board;
  action?: string; // "local" | "url" | "tts" | "source:<音频插件 ID>"
}

const AudioSelectorModal = ({ open, onClose, board, action }: AudioSelectorModalProps) => {
  const audioInputRef = useRef<HTMLInputElement>(null);

  // Modal states for different actions
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [ttsModalOpen, setTTSModalOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string | null>(null);

  // Trigger corresponding action based on action prop
  useEffect(() => {
    if (!open) return;

    switch (action) {
      case "local":
        audioInputRef.current?.click();
        break;
      case "url":
        setUrlModalOpen(true);
        break;
      case "tts":
        setTTSModalOpen(true);
        break;
      default:
        if (action?.startsWith("source:")) setSourceId(action.slice("source:".length));
    }
  }, [open, action]);

  const resetState = useMemoizedFn(() => {
    setUrlModalOpen(false);
    setTTSModalOpen(false);
    setSourceId(null);
  });

  const handleClose = useMemoizedFn(() => {
    resetState();
    onClose();
  });

  // 取消系统文件选择时释放当前 open/action，避免再次点「本地上传」不触发 effect
  useEffect(() => {
    const input = audioInputRef.current;
    if (!input) return;
    input.addEventListener("cancel", handleClose);
    return () => input.removeEventListener("cancel", handleClose);
  }, [handleClose]);

  const handleAddAudio = useMemoizedFn(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file) {
      const toastId = toast.loading(() => whiteboardAvT("processing.audio"));
      try {
        await AudioUtil.insertAudio(file, board, whiteboardMedia(board));
      } catch (error) {
        console.error("添加本地音频失败:", error);
        toast.error(whiteboardAvT("error.audio"));
      } finally {
        toast.dismiss(toastId);
        handleClose();
      }
    } else {
      handleClose();
    }
  });

  const handleRemoteConfirm = useMemoizedFn(async (url: string) => {
    try {
      await AudioUtil.insertAudioFromUrl(url, board);
      setUrlModalOpen(false);
      handleClose();
    } catch (error) {
      console.error("添加远程音频失败:", error);
      toast.error(whiteboardAvT("error.remoteAudio"));
    }
  });

  const handleOnlineConfirm = useMemoizedFn(async (result: OnlineAudioPickerResult) => {
    const selected = result.items[0];
    if (!selected) return;
    try {
      await AudioUtil.insertAudioFromMeta(
        board,
        buildOnlineAudioMeta(result.providerId, selected.ref, selected.title, selected.cover),
        selected.url ?? ""
      );
      handleClose();
    } catch (error) {
      console.error("添加插件音频失败:", error);
      toast.error(whiteboardAvT("error.audio"));
      throw error;
    }
  });

  const handleTTSConfirm = useMemoizedFn(async (audioBlob: Blob, text: string) => {
    const toastId = toast.loading(() => whiteboardAvT("saving.audio"));
    try {
      await AudioUtil.insertAudioFromTTS(audioBlob, text, board, whiteboardMedia(board));
      setTTSModalOpen(false);
      handleClose();
      toast.success(whiteboardAvT("added.audio"));
    } catch (error) {
      console.error("添加 TTS 音频失败:", error);
      toast.error(whiteboardAvT("error.audio"));
    } finally {
      toast.dismiss(toastId);
    }
  });

  return (
    <>
      <input ref={audioInputRef} type="file" accept="audio/*" hidden onChange={handleAddAudio} />

      {/* URL input modal */}
      <RemoteAudioSelectModal
        open={urlModalOpen}
        onCancel={handleClose}
        onConfirm={handleRemoteConfirm}
      />

      {/* TTS modal */}
      <TTSGenerateModal open={ttsModalOpen} onCancel={handleClose} onConfirm={handleTTSConfirm} />

      {sourceId && (
        <OnlineAudioSelectModal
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

export default AudioSelectorModal;

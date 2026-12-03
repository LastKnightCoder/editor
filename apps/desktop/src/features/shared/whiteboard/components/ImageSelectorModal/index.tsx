import { imageWebviewTranslator } from "../../image-webview.i18n";
import { whiteboardMedia, prepareWhiteboardImage } from "../../media";
import { useRef, useEffect, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { toast } from "@tau/ui";

import { Board as Board } from "@tau/whiteboard";
import { ImageUtil } from "@tau/whiteboard";
import { isWindowAttended } from "@/services/notifications/aiNotify";
import ImageAIGenerateModal from "./ImageAIGenerateModal";
import ImageUrlModal from "./ImageUrlModal";
import { generateWhiteboardImage } from "./imageActions";

interface ImageSelectorModalProps {
  open: boolean;
  onClose: () => void;
  board: Board;
  action?: string; // "local" | "url" | "ai"
}

const ImageSelectorModal = ({ open, onClose, board, action }: ImageSelectorModalProps) => {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [aiGenerateOpen, setAiGenerateOpen] = useState(false);

  // 根据 action 自动触发对应操作
  useEffect(() => {
    if (!open) return;

    if (action === "local") {
      // 直接触发本地上传
      imageInputRef.current?.click();
    } else if (action === "url") {
      setUrlModalOpen(true);
    } else if (action === "ai") {
      setAiGenerateOpen(true);
    }
  }, [open, action]);

  const handleClose = useMemoizedFn(() => {
    onClose();
  });

  // 取消系统文件选择时释放当前 open/action，避免再次点「本地上传」不触发 effect
  useEffect(() => {
    const input = imageInputRef.current;
    if (!input) return;
    input.addEventListener("cancel", handleClose);
    return () => input.removeEventListener("cancel", handleClose);
  }, [handleClose]);

  const handleAddImage = useMemoizedFn(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file) {
      const toastId = toast.loading(imageWebviewTranslator.t("image.processing"));
      try {
        await ImageUtil.insertImage(file, board, whiteboardMedia(board));
      } catch (error) {
        console.error("添加本地图片失败:", error);
        toast.error(imageWebviewTranslator.t("error.imageInsert"));
      } finally {
        toast.dismiss(toastId);
        onClose();
      }
    } else {
      onClose();
    }
  });

  const handleUrlModalCancel = useMemoizedFn(() => {
    setUrlModalOpen(false);
    onClose();
  });

  const handleAIGenerateCancel = useMemoizedFn(() => {
    setAiGenerateOpen(false);
    onClose();
  });

  const handleInsertFromUrl = useMemoizedFn(async (url: string) => {
    await ImageUtil.insertImageFromPath(url, board);
    toast.success(imageWebviewTranslator.t("image.inserted"));
    setUrlModalOpen(false);
    onClose();
  });

  const handleGenerateAIImage = useMemoizedFn(async (prompt: string, signal: AbortSignal) => {
    const result = await generateWhiteboardImage(prompt, signal);
    signal.throwIfAborted();
    await ImageUtil.insertImageFromPath(await prepareWhiteboardImage(board, result.url), board);
    if (isWindowAttended()) toast.success(imageWebviewTranslator.t("image.generated"));
    setAiGenerateOpen(false);
    onClose();
  });

  return (
    <>
      <input ref={imageInputRef} type="file" accept="image/*" hidden onChange={handleAddImage} />
      <ImageUrlModal
        open={urlModalOpen}
        onCancel={handleUrlModalCancel}
        onConfirm={handleInsertFromUrl}
      />
      <ImageAIGenerateModal
        open={aiGenerateOpen}
        onCancel={handleAIGenerateCancel}
        onConfirm={handleGenerateAIImage}
      />
    </>
  );
};

export default ImageSelectorModal;

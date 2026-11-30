// 压缩后暂存到 Rust 的截图列表：提交失败重试直接复用暂存，移除或清空时告知 Rust 丢弃。
// 反馈草稿与回复草稿共用。

import { useCallback, useRef, useState } from "react";
import {
  APP_FEEDBACK_LIMITS,
  discardFeedbackImage,
  stageFeedbackImage,
} from "../../../services/appFeedback";
import type { FeedbackIssue } from "./errors";
import { compressImage } from "./image";

export interface FeedbackImage {
  id: string;
  previewUrl: string;
}

export function useStagedImages() {
  const [images, setImages] = useState<FeedbackImage[]>([]);
  const [processing, setProcessing] = useState(0);
  const [imageError, setImageError] = useState<FeedbackIssue | null>(null);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const version = useRef(0);
  const generation = useRef(0);

  /** 返回 false 表示已达上限、无法解码或暂存失败（imageError 带原因） */
  const addImage = useCallback(async (file: Blob) => {
    if (imagesRef.current.length >= APP_FEEDBACK_LIMITS.images) {
      setImageError({
        kind: "message",
        key: "error.maxImages",
        values: { count: APP_FEEDBACK_LIMITS.images },
      });
      return false;
    }
    const currentGeneration = generation.current;
    version.current++;
    setProcessing(count => count + 1);
    try {
      const compressed = await compressImage(file);
      if (currentGeneration !== generation.current) {
        URL.revokeObjectURL(compressed.previewUrl);
        return false;
      }
      const id = crypto.randomUUID();
      try {
        await stageFeedbackImage(id, compressed.bytes);
      } catch (error) {
        URL.revokeObjectURL(compressed.previewUrl);
        discardFeedbackImage(id);
        throw error;
      }
      if (
        currentGeneration !== generation.current ||
        imagesRef.current.length >= APP_FEEDBACK_LIMITS.images
      ) {
        URL.revokeObjectURL(compressed.previewUrl);
        discardFeedbackImage(id);
        if (currentGeneration === generation.current)
          setImageError({
            kind: "message",
            key: "error.maxImages",
            values: { count: APP_FEEDBACK_LIMITS.images },
          });
        return false;
      }
      imagesRef.current = [...imagesRef.current, { id, previewUrl: compressed.previewUrl }];
      setImages(imagesRef.current);
      setImageError(null);
      return true;
    } catch (error) {
      if (currentGeneration === generation.current)
        setImageError({ kind: "cause", cause: error, fallback: "error.imageProcess" });
      return false;
    } finally {
      setProcessing(count => count - 1);
    }
  }, []);

  const removeImage = useCallback((id: string) => {
    const target = imagesRef.current.find(item => item.id === id);
    if (target) URL.revokeObjectURL(target.previewUrl);
    imagesRef.current = imagesRef.current.filter(item => item.id !== id);
    version.current++;
    setImages(imagesRef.current);
    discardFeedbackImage(id);
  }, []);

  const clear = useCallback(() => {
    generation.current++;
    version.current++;
    imagesRef.current.forEach(item => {
      URL.revokeObjectURL(item.previewUrl);
      discardFeedbackImage(item.id);
    });
    imagesRef.current = [];
    setImages([]);
    setImageError(null);
  }, []);

  return {
    images,
    processing,
    imageError,
    addImage,
    removeImage,
    clear,
    getImages: () => imagesRef.current,
    getVersion: () => version.current,
  };
}

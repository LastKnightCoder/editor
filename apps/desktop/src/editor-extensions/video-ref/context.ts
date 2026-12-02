import { createContext, useContext } from "react";

/** 节点所在正文：旧节点按它推断来源，右栏预览按它列出「本文中的这段视频」 */
export const VideoRefHostContext = createContext<{ contentId?: number }>({});

export const useVideoRefHost = () => useContext(VideoRefHostContext);

import { videoSurfaceT } from "@/services/video-surface.binding";
import { useEffect } from "react";
import toolRegistry from "@/tools";
import {
  VIDEO_TOOL_TARGET,
  createGetVideoNoteTranscriptRangeTool,
  createVideoNoteSearchTool,
  type TranscriptToolTarget,
} from "@/tools/videoNoteSearchTool";

/** 注册页面专属工具，返回工具作用域：交给本页对话的 ChatContainer toolScope，别的对话拿不到 */
export const useVideoNoteChat = (
  videoNoteId: number,
  mainDbName: string,
  active = true,
  target: TranscriptToolTarget = VIDEO_TOOL_TARGET
) => {
  const sourceId = `${target.media}-note-${videoNoteId}`;
  useEffect(() => {
    if (!active) return;
    const tools = [
      createVideoNoteSearchTool(videoNoteId, mainDbName, target),
      createGetVideoNoteTranscriptRangeTool(videoNoteId, target),
    ];
    const audio = target.media === "audio";
    toolRegistry.registerScopedTools(sourceId, audio ? "音频笔记转录" : "视频笔记转录", tools, {
      getLabel: () => videoSurfaceT(audio ? "tools.audioTranscript" : "tools.transcript"),
    });

    return () => {
      toolRegistry.unregisterSource(sourceId);
    };
  }, [sourceId, videoNoteId, mainDbName, active, target]);

  return sourceId;
};

export default useVideoNoteChat;

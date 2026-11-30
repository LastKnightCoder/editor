import { invoke } from "@/electron";
import type {
  VideoNoteSharing,
  VideoSourceRef,
  VideoSourceStatus,
  VideoSourceUsage,
  VideoDeleteTarget,
  VideoDeleteImpact,
} from "@/types/video-source";

export const getVideoSourceReference = (videoNoteId: number): Promise<VideoSourceRef> =>
  invoke("video-source:reference", videoNoteId);

export const getVideoSourceStatus = (sources: VideoSourceRef[]): Promise<VideoSourceStatus[]> =>
  invoke("video-source:status", sources);

export const inferVideoSource = (contentId: number): Promise<VideoSourceRef | null> =>
  invoke("video-source:infer", contentId);

export const relinkLocalVideoSource = (
  source: VideoSourceRef,
  filePath: string
): Promise<{ references: number }> => invoke("video-source:relink-local", { source, filePath });

export const getVideoSourceUsage = (videoNoteId: number): Promise<VideoSourceUsage> =>
  invoke("video-source:usage", videoNoteId);

export const getVideoNoteSharing = (contentId: number): Promise<VideoNoteSharing> =>
  invoke("video-source:note-sharing", contentId);

export const getVideoDeleteImpact = (target: VideoDeleteTarget): Promise<VideoDeleteImpact> =>
  target.kind === "video" && !target.videoIds
    ? getVideoSourceUsage(target.id).then(usage => ({ ...usage, retainedContents: 0 }))
    : invoke("video-source:delete-impact", target);

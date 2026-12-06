import type { SelectedVideoItem } from "@tau/plugins";
import { createOnlineProjectMedia } from "@/commands/project";
import { buildOnlineVideoMeta } from "@/types/online-video";
import { buildOnlineAudioMeta } from "@/types/online-audio";

export function addOnlineProjectMedia(
  kind: "video" | "audio",
  selection: {
    providerId: string;
    providerName: string;
    items: readonly SelectedVideoItem[];
    groupTitle?: string;
  },
  projectId: number,
  parentId?: number
) {
  const buildMeta = kind === "video" ? buildOnlineVideoMeta : buildOnlineAudioMeta;
  return createOnlineProjectMedia({
    kind,
    projectId,
    parentId,
    items: selection.items.map(item => ({
      title: item.title || selection.providerName,
      metaInfo: buildMeta(selection.providerId, item.ref, item.title, item.cover),
    })),
    ...(selection.items.length > 1 && selection.groupTitle
      ? {
          group: {
            title: selection.groupTitle,
            content: [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
          },
        }
      : {}),
  });
}

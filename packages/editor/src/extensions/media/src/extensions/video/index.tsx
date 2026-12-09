import { BUILTIN_CONTENT_RESOURCES } from "@tau/db-schema/content-resources";
import { defineElement, defineExtension } from "@tau/editor/api";
import { editorT } from "../../../../../i18n-runtime";
import { extractMediaFileName } from "../../utils/mediaFileName";

import { type VideoElement } from "../../types/index";
import VideoComponent from "./components/VideoComponent/index";
import { videoIngestSpec } from "./ingest";
import blockPanelItems from "./block-panel-items/index";
import { videoCommands, videoMenuItems } from "./utils/menu";

const videoExtension = defineExtension({
  id: "tau.video",
  elements: [
    defineElement<VideoElement>({
      type: "video",
      dataVersion: 1,
      resources: BUILTIN_CONTENT_RESOURCES["video"],
      kind: "block",
      isVoid: true,
      render: VideoComponent,
      drag: {
        self: true,
        children: true,
        preview: (element, editor) => {
          const typeLabel = editorT(editor, "block.video");
          const metaTitle =
            typeof element.metaInfo?.title === "string" ? element.metaInfo.title.trim() : "";
          const rawName = extractMediaFileName(element.src);
          const text = metaTitle || rawName || undefined;
          return {
            label: typeLabel,
            text,
            icon: "video",
          };
        },
      },
      // 拖入 / 粘贴视频文件的认领（01 §5.4 ingest）
      ingest: videoIngestSpec,
    }),
  ],
  blockPanel: blockPanelItems,
  commands: videoCommands,
  menu: videoMenuItems,
});

export default videoExtension;

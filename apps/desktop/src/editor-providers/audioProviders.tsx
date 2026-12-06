import { getAudioProviders } from "@/commands/plugin-audio";
import { type MediaInsertSource } from "@tau/editor/extensions/media/services";
import { Podcast } from "lucide-react";

import OnlineAudioSelectModal, {
  type OnlineAudioPickerResult,
} from "@/components/OnlineAudioSelectModal";
import { rendererAudioRegistry } from "@/app/plugins/video-bridge";
import { buildOnlineAudioMeta } from "@/types/online-audio";

import { showMediaNode } from "./mediaModalHost";

/** 每个启用的音频提供方一个插入入口，名称与图标取提供方定义；插件启停后下次打开菜单即更新。 */
export const getDesktopAudioInsertSources = (): MediaInsertSource[] =>
  getAudioProviders().providers.map(definition => ({
    id: `audio-plugin:${definition.id}`,
    label: definition.name,
    icon: rendererAudioRegistry.getRegistration(definition.id)?.definition.icon ?? Podcast,
    mediaTypes: ["audio"],
    open: ({ onInsert }) => {
      const close = showMediaNode(
        <OnlineAudioSelectModal
          providerId={definition.id}
          open
          onCancel={() => close()}
          onConfirm={(result: OnlineAudioPickerResult) => {
            const payloads = result.items.map(item => ({
              src: item.url ?? "",
              title: item.title,
              metaInfo: buildOnlineAudioMeta(result.providerId, item.ref, item.title, item.cover),
            }));
            if (payloads.length === 1) onInsert(payloads[0]);
            else if (payloads.length > 1) onInsert(payloads);
            close();
          }}
        />
      );
    },
  }));

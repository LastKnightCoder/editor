import { type MediaInsertSource } from "@tau/editor/extensions/media/services";
import { Podcast } from "lucide-react";

import OnlineAudioSelectModal from "@/components/OnlineAudioSelectModal";
import { getAudioProviders } from "@/commands/plugin-audio";
import { buildOnlineAudioMeta } from "@/types/online-audio";

import { showMediaNode } from "./mediaModalHost";

/** 每个启用的音频插件一个插入入口，名称取插件名；插件启停后下次打开菜单即更新。 */
export const getDesktopAudioInsertSources = (): MediaInsertSource[] =>
  getAudioProviders().providers.map(provider => ({
    id: `audio-plugin:${provider.id}`,
    label: provider.name,
    icon: Podcast,
    mediaTypes: ["audio"],
    open: ({ onInsert }) => {
      const close = showMediaNode(
        <OnlineAudioSelectModal
          providerId={provider.id}
          open
          onCancel={() => close()}
          onConfirm={result => {
            onInsert({
              src: result.url,
              title: result.title,
              metaInfo: buildOnlineAudioMeta(
                result.providerId,
                result.ref,
                result.title,
                result.cover
              ),
            });
            close();
          }}
        />
      );
    },
  }));

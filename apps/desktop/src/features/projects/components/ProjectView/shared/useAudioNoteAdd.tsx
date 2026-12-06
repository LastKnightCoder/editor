import { useRef, useState } from "react";
import type { AudioMetaInfo, CreateProjectItem } from "@/types";
import { buildOnlineAudioMeta } from "@/types/online-audio";
import RemoteAudioSelectModal from "@/components/RemoteAudioSelectModal";
import OnlineAudioSelectModal from "@/components/OnlineAudioSelectModal";
import { AUDIO_PLUGIN_MENU_PREFIX } from "./constants/menuItems";
import { audioProjectItem, pickLocalAudioProjectItem } from "./audioNoteItem";
import { desktopI18n } from "@/app/i18n/runtime";
import { projectAudioT } from "../AudioNoteView/binding";
import useSettingStore from "@/stores/useSettingStore";
import { recordingKey, useRecordingSession } from "@/components/MediaNote/recordingSession";

type AddItem = (item: CreateProjectItem) => unknown;

const titleOfUrl = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "") || url;
  } catch {
    return url;
  }
};

/**
 * 项目树「添加音频」的三种来源：本地文件、远程地址、音频插件。
 * handle 认领菜单键（返回是否处理），建好的条目交给调用方挂进树里；弹窗由 modals 渲染。
 */
export function useAudioNoteAdd() {
  const [modal, setModal] = useState<
    { kind: "remote" } | { kind: "plugin"; providerId: string } | null
  >(null);
  const pending = useRef<AddItem | null>(null);

  const handle = async (key: string, add: AddItem): Promise<boolean> => {
    if (key === "add-local-audio-note-project-item") {
      const item = await pickLocalAudioProjectItem();
      if (item) await add(item);
      return true;
    }
    if (key === "add-record-audio-note-project-item") {
      const time = new Date().toLocaleString(desktopI18n.getSnapshot(), {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
      const item = await audioProjectItem(
        { type: "recording", resourcePath: "" },
        projectAudioT("add.title", { time })
      );
      if (!item) return true;
      // 打开这条音频笔记时直接开始录音
      useRecordingSession
        .getState()
        .autoStart.add(
          recordingKey(useSettingStore.getState().setting.database.active, item.refId)
        );
      await add(item);
      return true;
    }
    if (key === "add-remote-audio-note-project-item") {
      pending.current = add;
      setModal({ kind: "remote" });
      return true;
    }
    if (key.startsWith(AUDIO_PLUGIN_MENU_PREFIX)) {
      pending.current = add;
      setModal({ kind: "plugin", providerId: key.slice(AUDIO_PLUGIN_MENU_PREFIX.length) });
      return true;
    }
    return false;
  };

  const finish = async (meta: AudioMetaInfo, title: string) => {
    const add = pending.current;
    setModal(null);
    pending.current = null;
    const item = await audioProjectItem(meta, title);
    if (item && add) await add(item);
  };

  const modals = (
    <>
      <RemoteAudioSelectModal
        open={modal?.kind === "remote"}
        onCancel={() => setModal(null)}
        onConfirm={url => void finish({ type: "remote", url }, titleOfUrl(url))}
      />
      {modal?.kind === "plugin" && (
        <OnlineAudioSelectModal
          open
          providerId={modal.providerId}
          onCancel={() => setModal(null)}
          onConfirm={selection =>
            void finish(
              buildOnlineAudioMeta(
                selection.providerId,
                selection.ref,
                selection.title,
                selection.cover
              ),
              selection.title
            )
          }
        />
      )}
    </>
  );

  return { handle, modals };
}

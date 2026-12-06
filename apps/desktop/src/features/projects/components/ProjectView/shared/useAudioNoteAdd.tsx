import { useEffect, useRef, useState } from "react";
import { type AudioMetaInfo, type CreateProjectItem, type ProjectItem } from "@/types";
import RemoteAudioSelectModal from "@/components/RemoteAudioSelectModal";
import OnlineAudioSelectModal, {
  type OnlineAudioPickerResult,
} from "@/components/OnlineAudioSelectModal";
import { AUDIO_PLUGIN_MENU_PREFIX } from "./constants/menuItems";
import { audioProjectItem, pickLocalAudioProjectItem } from "./audioNoteItem";
import { desktopI18n } from "@/app/i18n/runtime";
import { projectAudioT } from "../AudioNoteView/binding";
import useSettingStore from "@/stores/useSettingStore";
import { recordingKey, useRecordingSession } from "@/components/MediaNote/recordingSession";

export interface AudioAddTarget {
  add: (item: CreateProjectItem, options?: { quiet?: boolean }) => Promise<ProjectItem | null>;
  addOnlineMedia(result: OnlineAudioPickerResult): Promise<void>;
}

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
  const pending = useRef<{ target: AudioAddTarget; generation: number } | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      pending.current = null;
    },
    []
  );
  const cancel = () => {
    generation.current++;
    pending.current = null;
    setModal(null);
  };

  const handle = async (key: string, target: AudioAddTarget): Promise<boolean> => {
    if (key === "add-local-audio-note-project-item") {
      const item = await pickLocalAudioProjectItem();
      if (item) await target.add(item);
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
      await target.add(item);
      return true;
    }
    if (key === "add-remote-audio-note-project-item") {
      pending.current = { target, generation: ++generation.current };
      setModal({ kind: "remote" });
      return true;
    }
    if (key.startsWith(AUDIO_PLUGIN_MENU_PREFIX)) {
      pending.current = { target, generation: ++generation.current };
      setModal({ kind: "plugin", providerId: key.slice(AUDIO_PLUGIN_MENU_PREFIX.length) });
      return true;
    }
    return false;
  };

  const finish = async (meta: AudioMetaInfo, title: string) => {
    const current = pending.current;
    if (!current) return;
    const item = await audioProjectItem(meta, title);
    if (generation.current !== current.generation) return;
    if (!item) throw new Error("audio create failed");
    await current.target.add(item);
    if (generation.current === current.generation) cancel();
  };

  const handleOnlineAudioConfirm = async (result: OnlineAudioPickerResult) => {
    const current = pending.current;
    if (!current) throw new DOMException("选择已结束", "AbortError");
    await current.target.addOnlineMedia(result);
    if (generation.current === current.generation) cancel();
  };

  const modals = (
    <>
      <RemoteAudioSelectModal
        open={modal?.kind === "remote"}
        onCancel={cancel}
        onConfirm={url => finish({ type: "remote", url }, titleOfUrl(url))}
      />
      {modal?.kind === "plugin" && (
        <OnlineAudioSelectModal
          open
          providerId={modal.providerId}
          onCancel={cancel}
          onConfirm={handleOnlineAudioConfirm}
        />
      )}
    </>
  );

  return { handle, modals };
}

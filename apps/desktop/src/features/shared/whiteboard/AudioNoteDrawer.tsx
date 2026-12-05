/**
 * 白板上的音频笔记：右键音频元素「打开音频笔记」，按音频来源找到（或新建）音频笔记，
 * 在右侧抽屉里用音频笔记页的窄版排布（上半听、下半记）。同一段音频共用一份笔记。
 */

import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useLocalStorageState } from "ahooks";
import { Drawer, Loading, toast, useRetainedValue } from "@tau/ui";
import { IResourceService } from "@tau/shared/host-services";
import { useBoard } from "@tau/whiteboard";
import type { AudioElement } from "@tau/whiteboard";
import { findOrCreateAudioNote } from "@/commands/audio-notes";
import type { AudioMetaInfo } from "@/types";
import { isOnlineAudioMeta } from "@/types/online-audio";
import { useProjectAudioI18n } from "@/features/projects/components/ProjectView/AudioNoteView/i18n";

// 音频笔记页连带编辑器与对话，打开抽屉时再加载
const AudioNoteView = lazy(
  () => import("@/features/projects/components/ProjectView/AudioNoteView")
);

const fileName = (value: string) => {
  try {
    return decodeURIComponent(value.split(/[\\/]/).pop() || "") || value;
  } catch {
    return value;
  }
};

async function metaOf(
  element: AudioElement,
  resolve?: (src: string) => Promise<string>
): Promise<AudioMetaInfo> {
  if (isOnlineAudioMeta(element.metaInfo)) return element.metaInfo;
  if (/^https?:\/\//i.test(element.src)) return { type: "remote", url: element.src };
  // 协作资源先落到本机，音频笔记要本地文件才能画波形与转录
  const filePath =
    element.src.startsWith("tau-collab-") && resolve ? await resolve(element.src) : element.src;
  return { type: "local", filePath };
}

export function AudioNoteDrawer({ isCurrent }: { isCurrent: () => boolean }) {
  const { t } = useProjectAudioI18n();
  const board = useBoard();
  const [active, setActive] = useState<{ audioNoteId: number; title: string } | null>(null);
  const shown = useRetainedValue(active);
  const [width, setWidth] = useLocalStorageState("whiteboard-audio-note-width", {
    defaultValue: 440,
  });
  const ticket = useRef(0);

  useEffect(() => {
    const open = async (element: AudioElement) => {
      const current = ++ticket.current;
      if (!isCurrent()) return;
      try {
        const resolve = board.getService(IResourceService).remoteResourceToLocal;
        const note = await findOrCreateAudioNote(await metaOf(element, resolve));
        if (current !== ticket.current || !isCurrent()) return;
        setActive({
          audioNoteId: note.id,
          title:
            element.title ||
            element.metaInfo?.title ||
            fileName(element.src) ||
            t("audio.untitled"),
        });
      } catch (error) {
        console.error("Open whiteboard audio note failed:", error);
        toast.error(t("error.load"));
      }
    };
    board.on("tau.audio-note.open", open);
    return () => {
      ticket.current++;
      board.off("tau.audio-note.open", open);
    };
  }, [board, isCurrent, t]);

  return (
    <Drawer
      modal={false}
      open={active != null}
      onOpenChange={open => !open && setActive(null)}
      label={t("drawer.label")}
      closeLabel={t("drawer.close")}
      width={width || 440}
      onWidthChange={setWidth}
      minWidth={360}
      maxWidth={760}
      fill
      isolateKeyboard
      className="z-50 overflow-hidden"
    >
      {shown && (
        <Suspense fallback={<Loading minHeight={0} />}>
          <AudioNoteView
            key={shown.audioNoteId}
            audioNoteId={shown.audioNoteId}
            embedded
            chatContextActive={active != null}
            embeddedTitle={shown.title}
          />
        </Suspense>
      )}
    </Drawer>
  );
}

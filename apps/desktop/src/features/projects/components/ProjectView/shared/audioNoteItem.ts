import { createAudioNote, getFileBaseName, selectFile } from "@/commands";
import { CreateProjectItem, EProjectItemType, type AudioMetaInfo } from "@/types";
import { projectsTranslator } from "@/features/projects/i18n";
import { toast } from "@tau/ui";

export const AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "webm"];

/** 建一条音频笔记，返回待挂进项目树的条目；失败时提示并返回 null */
export async function audioProjectItem(
  meta: AudioMetaInfo,
  title: string
): Promise<CreateProjectItem | null> {
  try {
    const note = await createAudioNote(meta);
    return {
      title,
      content: [],
      children: [],
      refType: "audio-note",
      refId: note.id,
      projectItemType: EProjectItemType.AudioNote,
      count: 0,
      whiteboardContentId: 0,
    };
  } catch (error) {
    console.error("Failed to create audio note:", error);
    toast.error(projectsTranslator.t("audio.createFailed"));
    return null;
  }
}

/** 选一个本地音频文件建音频笔记；取消或失败时为 null */
export async function pickLocalAudioProjectItem(): Promise<CreateProjectItem | null> {
  const filePath = await selectFile({
    properties: ["openFile"],
    filters: [{ name: "Audio", extensions: AUDIO_EXTENSIONS }],
  });
  if (!filePath?.[0]) return null;
  return audioProjectItem(
    { type: "local", filePath: filePath[0] },
    await getFileBaseName(filePath[0], true)
  );
}

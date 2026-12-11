import { useSettingsStore } from "@/app/settingsStore";
import { locateEntity } from "@/commands/entity";
import { getProjectItemByRef } from "@/commands/project";
import { normalizeEntityRefKind } from "@/entity/ref";
import { bindDatabaseCommands } from "@/services/command-context";
import { openEntity, openMediaNoteItem } from "@/services/open-content";
import { openPage } from "@/services/page-navigation";
import { assertCurrentDatabase, currentDatabaseName } from "./aiNotify";
import { aiNotifyText } from "./ai.i18n";

export async function openMediaNoteTarget(
  media: "video" | "audio",
  recordId: number,
  databaseName: string,
  chatId?: string
): Promise<void> {
  assertCurrentDatabase(databaseName);
  const commands = bindDatabaseCommands({ getProjectItemByRef }, { databaseName });
  const items = await commands.getProjectItemByRef(`${media}-note`, recordId);
  assertCurrentDatabase(databaseName);
  const item = items.find(item => item.projects.length > 0);
  if (!item) throw new Error(aiNotifyText("error.targetUnavailable"));
  useSettingsStore.getState().closeSettings();
  openPage("project-detail", {
    id: item.projects[0],
    itemId: item.id,
    ...(chatId ? { chatId } : {}),
  });
}

export async function openChatTarget(
  chatScope: string,
  chatId: string,
  databaseName = currentDatabaseName()
): Promise<void> {
  assertCurrentDatabase(databaseName);
  useSettingsStore.getState().closeSettings();
  const [scope, ref] = chatScope.split(":");
  if (scope === "pdf-chat" && ref) {
    openPage("pdf-detail", { pdfId: Number(ref), chatId });
  } else if (scope === "vibe-learning-chat" && ref) {
    openPage("vibe-learning-detail", { id: Number(ref), chatId });
  } else if ((scope === "video-note-chat" || scope === "audio-note-chat") && ref) {
    await openMediaNoteTarget(
      scope === "video-note-chat" ? "video" : "audio",
      Number(ref),
      databaseName,
      chatId
    );
  } else {
    openPage("chat", chatId ? { id: chatId } : undefined);
  }
}

export async function openContentById(contentId: number, databaseName: string): Promise<void> {
  assertCurrentDatabase(databaseName);
  useSettingsStore.getState().closeSettings();
  const commands = bindDatabaseCommands({ locateEntity }, { databaseName });
  const location = await commands.locateEntity({ contentId });
  assertCurrentDatabase(databaseName);
  if (location?.kind === "video-note-item" || location?.kind === "audio-note-item") {
    await openMediaNoteItem(location.kind, location.id, {
      ownerId: location.kind === "video-note-item" ? location.videoNoteId : location.audioNoteId,
    });
    return;
  }
  const kind = location && normalizeEntityRefKind(location.kind);
  if (!location || !kind) throw new Error(aiNotifyText("error.targetUnavailable"));
  await openEntity({ kind, id: location.id });
}

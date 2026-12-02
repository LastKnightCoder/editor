import { ipcMain } from "electron";
import { libraryRequestHandler } from "../services/library-storage/request";
import {
  diarizationStatus,
  diarize,
  installDiarization,
  removeDiarization,
} from "../services/speaker-diarization";

const running = new Map<string, AbortController>();
const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

export default {
  init() {
    registerLibraryHandler("speaker-diarization:status", () => diarizationStatus());
    registerLibraryHandler("speaker-diarization:install", event =>
      installDiarization((received, total) => {
        if (!event.sender.isDestroyed())
          event.sender.send("speaker-diarization:progress", { received, total });
      })
    );
    registerLibraryHandler("speaker-diarization:remove", () => removeDiarization());
    registerLibraryHandler(
      "speaker-diarization:run",
      async (event, requestId: string, audioPath: string, numSpeakers?: number) => {
        const controller = new AbortController();
        const key = `${event.sender.id}:${requestId}`;
        running.set(key, controller);
        const cancel = () => controller.abort();
        event.sender.once("destroyed", cancel);
        event.sender.once("render-process-gone", cancel);
        event.sender.once("did-navigate", cancel);
        try {
          return await diarize(audioPath, { numSpeakers, signal: controller.signal });
        } finally {
          running.delete(key);
          event.sender.off("destroyed", cancel);
          event.sender.off("render-process-gone", cancel);
          event.sender.off("did-navigate", cancel);
        }
      }
    );
    ipcMain.handle("speaker-diarization:cancel", (event, requestId: string) => {
      running.get(`${event.sender.id}:${requestId}`)?.abort();
    });
  },
};

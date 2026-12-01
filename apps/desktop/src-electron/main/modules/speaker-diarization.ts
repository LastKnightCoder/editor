import { ipcMain } from "electron";
import {
  diarizationStatus,
  diarize,
  installDiarization,
  removeDiarization,
} from "../services/speaker-diarization";

const running = new Map<string, AbortController>();

export default {
  init() {
    ipcMain.handle("speaker-diarization:status", () => diarizationStatus());
    ipcMain.handle("speaker-diarization:install", event =>
      installDiarization((received, total) => {
        if (!event.sender.isDestroyed())
          event.sender.send("speaker-diarization:progress", { received, total });
      })
    );
    ipcMain.handle("speaker-diarization:remove", () => removeDiarization());
    ipcMain.handle(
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

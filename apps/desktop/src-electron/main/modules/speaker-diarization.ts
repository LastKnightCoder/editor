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
      async (_event, requestId: string, audioPath: string, numSpeakers?: number) => {
        const controller = new AbortController();
        running.set(requestId, controller);
        try {
          return await diarize(audioPath, { numSpeakers, signal: controller.signal });
        } finally {
          running.delete(requestId);
        }
      }
    );
    ipcMain.handle("speaker-diarization:cancel", (_event, requestId: string) => {
      running.get(requestId)?.abort();
    });
  },
};

/**
 * 音频笔记录音的写盘端：渲染进程每秒送来一段 MediaRecorder 数据，这里追加到资料库下的
 * recordings/<会话>.webm.part，旁边的 .json 记下属于哪条音频笔记；崩溃最多丢最后一段。
 * 结束时用 ffmpeg 原样重新封装（补上时长与索引，MediaRecorder 的 WebM 不能拖动），
 * 移入资源目录并写回音频笔记；ffmpeg 不可用时保留原文件。下次打开时可恢复未结束的录音。
 */

import { ipcMain, systemPreferences } from "electron";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import log from "electron-log";
import { toLibraryResourceReference } from "@tau/shared/resource-path";
import { libraryExecution } from "../services/library-storage/host";
import { libraryRequestHandler } from "../services/library-storage/request";
import { isMissingFile } from "../services/library-storage/error";
import FfmpegService from "../utils/FfmpegService";
import databaseModule from "./database";
import AudioNoteTable from "./tables/audio-note";

const RECORDINGS_DIR = "recordings";
const RESOURCES_DIR = "resources";
const SESSION_ID = /^[a-f0-9-]{36}$/;

interface SessionInfo {
  audioNoteId: number;
  database: string;
  startedAt: number;
}

export interface PendingRecording extends SessionInfo {
  sessionId: string;
  bytes: number;
}

const root = () => libraryExecution.paths().location.root;
const recordingsDir = () => path.join(root(), RECORDINGS_DIR);
const partOf = (sessionId: string) => {
  if (!SESSION_ID.test(sessionId)) throw new Error("录音会话无效");
  return path.join(recordingsDir(), `${sessionId}.webm.part`);
};
const infoOf = (sessionId: string) => partOf(sessionId).replace(/\.webm\.part$/, ".json");

const registerLibraryHandler: typeof ipcMain.handle = (channel, handler) =>
  ipcMain.handle(channel, libraryRequestHandler(handler));

/** 同一会话的写入串行，结束等最后一段写完 */
const writes = new Map<string, Promise<void>>();
const finishing = new Map<string, Promise<Awaited<ReturnType<typeof commit>>>>();
function queue(sessionId: string, task: () => Promise<void>) {
  const key = `${root()}\0${sessionId}`;
  const next = (writes.get(key) ?? Promise.resolve()).then(task);
  writes.set(
    key,
    next.catch(() => undefined)
  );
  return next;
}

async function readInfo(sessionId: string): Promise<SessionInfo> {
  const info = JSON.parse(await fs.readFile(infoOf(sessionId), "utf8")) as SessionInfo;
  const library = libraryExecution.paths().location.name;
  if (library && library.replace(/\.db$/, "") !== info.database.replace(/\.db$/, ""))
    throw new Error("录音会话不属于当前资料库");
  return info;
}

function remux(ffmpeg: string, input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-v", "error", "-y", "-i", input, "-c", "copy", output], {
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 2000) stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", code =>
      code === 0 ? resolve() : reject(new Error(`重新封装失败（${code}）：${stderr.trim()}`))
    );
  });
}

/** 把会话文件收成资源，写回音频笔记的来源与时长 */
async function commit(sessionId: string, durationMs?: number) {
  await writes.get(`${root()}\0${sessionId}`);
  const info = await readInfo(sessionId);
  const db = databaseModule.getDatabase(info.database);
  if (!db) throw new Error("录音所属资料库未打开");
  const part = partOf(sessionId);
  const resources = path.join(root(), RESOURCES_DIR);
  await fs.mkdir(resources, { recursive: true });
  const output = path.join(resources, `${sessionId}.webm`);
  const resourcePath = toLibraryResourceReference(output, root());
  const existing = AudioNoteTable.getById(db, info.audioNoteId);
  if (
    existing.metaInfo.type === "recording" &&
    existing.metaInfo.resourcePath === resourcePath &&
    (await fs.stat(output).then(
      () => true,
      () => false
    ))
  ) {
    await fs.rm(infoOf(sessionId), { force: true });
    await fs.rm(part, { force: true });
    return existing;
  }
  try {
    await remux(await FfmpegService.ensureBinary(), part, output);
  } catch (error) {
    log.warn("[audio-recording] 重新封装失败，保留原始录音", error);
    await fs.copyFile(part, output);
  }
  let saved;
  try {
    if (databaseModule.getDatabase(info.database) !== db)
      throw new Error("录音所属资料库连接已变化");
    saved = db.transaction(() => {
      const note = AudioNoteTable.updateMeta(db, {
        id: info.audioNoteId,
        metaInfo: { type: "recording", resourcePath },
      });
      return durationMs && durationMs > 0
        ? AudioNoteTable.updateDuration(db, { id: info.audioNoteId, durationMs })
        : note;
    })();
  } catch (error) {
    await fs.rm(output, { force: true }).catch(() => undefined);
    throw error;
  }
  await fs.rm(infoOf(sessionId), { force: true });
  await fs.rm(part, { force: true });
  return saved;
}

async function pending(): Promise<PendingRecording[]> {
  let names: string[];
  try {
    names = await fs.readdir(recordingsDir());
  } catch (error) {
    if (isMissingFile(error)) return [];
    throw error;
  }
  const result: PendingRecording[] = [];
  for (const name of names) {
    const sessionId = name.replace(/\.json$/, "");
    if (
      !name.endsWith(".json") ||
      !SESSION_ID.test(sessionId) ||
      writes.has(`${root()}\0${sessionId}`)
    )
      continue;
    try {
      const info = await readInfo(sessionId);
      const { size } = await fs.stat(partOf(sessionId));
      result.push({ ...info, sessionId, bytes: size });
    } catch (error) {
      log.warn("[audio-recording] 跳过无法读取的录音会话", sessionId, error);
    }
  }
  return result;
}

export default {
  init() {
    ipcMain.handle("audio-recording:request-permission", async () => {
      if (process.platform !== "darwin") return true;
      if (systemPreferences.getMediaAccessStatus("microphone") === "granted") return true;
      return systemPreferences.askForMediaAccess("microphone");
    });
    registerLibraryHandler(
      "audio-recording:start",
      async (_event, payload: { audioNoteId: number; database: string }) => {
        const sessionId = randomUUID();
        await fs.mkdir(recordingsDir(), { recursive: true });
        await fs.writeFile(partOf(sessionId), new Uint8Array());
        const info: SessionInfo = { ...payload, startedAt: Date.now() };
        await fs.writeFile(infoOf(sessionId), JSON.stringify(info));
        writes.set(`${root()}\0${sessionId}`, Promise.resolve());
        return sessionId;
      }
    );
    registerLibraryHandler(
      "audio-recording:append",
      (_event, sessionId: string, chunk: Uint8Array) => {
        if (finishing.has(`${root()}\0${sessionId}`)) throw new Error("录音正在收尾");
        return queue(sessionId, async () => {
          await readInfo(sessionId);
          await fs.appendFile(partOf(sessionId), chunk);
        });
      }
    );
    registerLibraryHandler(
      "audio-recording:finish",
      async (_event, sessionId: string, durationMs?: number) => {
        const key = `${root()}\0${sessionId}`;
        const current = finishing.get(key);
        if (current) return current;
        const task = commit(sessionId, durationMs);
        finishing.set(key, task);
        try {
          return await task;
        } finally {
          writes.delete(key);
          finishing.delete(key);
        }
      }
    );
    registerLibraryHandler("audio-recording:discard", async (_event, sessionId: string) => {
      if (finishing.has(`${root()}\0${sessionId}`)) throw new Error("录音正在收尾");
      await writes.get(`${root()}\0${sessionId}`);
      writes.delete(`${root()}\0${sessionId}`);
      await fs.rm(partOf(sessionId), { force: true });
      await fs.rm(infoOf(sessionId), { force: true });
    });
    registerLibraryHandler("audio-recording:pending", () => pending());
  },
};

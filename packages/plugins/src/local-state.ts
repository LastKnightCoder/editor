import { readFile, open, rename, mkdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { assertLocalId } from "./ids";

interface StateFile {
  version: 1;
  enabled: Record<string, boolean>;
}
function flags(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("插件启用配置无效");
  const result: Record<string, boolean> = Object.create(null);
  for (const [id, enabled] of Object.entries(value)) {
    assertLocalId(id);
    if (typeof enabled !== "boolean") throw new Error("插件启用配置无效");
    result[id] = enabled;
  }
  return result;
}

function parseState(contents: string): StateFile {
  const value: unknown = JSON.parse(contents);
  if (!value || typeof value !== "object" || !("version" in value) || value.version !== 1)
    throw new Error("插件启用配置版本无效");
  return { version: 1, enabled: flags("enabled" in value ? value.enabled : undefined) };
}

async function writeSyncedFile(file: string, contents: string | Buffer) {
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** 主进程是唯一写入者，内容装配读取同一份已落盘意图。 */
export async function readLocalPluginState(directory: string): Promise<StateFile> {
  return parseState(await readFile(path.join(directory, ".enabled.json"), "utf8"));
}

export class LocalPluginPreferences {
  private state: StateFile = { version: 1, enabled: {} };
  private pending: Promise<void> = Promise.resolve();
  constructor(private readonly directory: string) {}
  async load() {
    let contents: Buffer;
    try {
      contents = await readFile(path.join(this.directory, ".enabled.json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return this.save({ version: 1, enabled: {} });
    }
    try {
      this.state = parseState(contents.toString("utf8"));
    } catch (error) {
      const discarded = path.join(this.directory, ".discarded");
      await mkdir(discarded, { recursive: true });
      const backup = path.join(discarded, `enabled-${randomUUID()}.json`);
      await writeSyncedFile(backup, contents);
      await this.save({ version: 1, enabled: {} });
      console.warn(
        `[plugin-local] 插件启用配置损坏，原文件已保留至 ${backup}，插件已全部停用`,
        error
      );
    }
  }
  enabled(id: string, fallback: boolean) {
    return Object.hasOwn(this.state.enabled, id) ? this.state.enabled[id] : fallback;
  }
  set(id: string, enabled: boolean) {
    assertLocalId(id);
    if (typeof enabled !== "boolean") return Promise.reject(new Error("启用状态无效"));
    return this.update(state => ({ ...state, enabled: { ...state.enabled, [id]: enabled } }));
  }
  forget(id: string) {
    assertLocalId(id);
    return this.update(state => {
      const enabled = { ...state.enabled };
      delete enabled[id];
      return { ...state, enabled };
    });
  }
  private update(change: (state: StateFile) => StateFile) {
    const task = this.pending.then(async () => {
      const next = change(this.state);
      if (next !== this.state) await this.save(next);
    });
    this.pending = task.catch(() => undefined);
    return task;
  }
  private async save(state: StateFile) {
    await mkdir(this.directory, { recursive: true });
    const temporary = path.join(this.directory, `.enabled-${randomUUID()}.tmp`);
    try {
      await writeSyncedFile(temporary, JSON.stringify(state));
      await rename(temporary, path.join(this.directory, ".enabled.json"));
      this.state = state;
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

import { RpcMessageType, RpcRequestMessage, RpcResponseMessage } from "@/types";
import BackendWebSocketServer from "../utils/BackendWebSocketServer";
import PathUtil from "../utils/PathUtil";
import { NEW_USER_SETTING } from "../../../shared/new-user-setting";
import isEqual from "lodash/isEqual";
import fs from "node:fs/promises";
import fsExtra from "fs-extra/esm";
import { join } from "node:path";
import { assertProviderSettingsShape } from "../services/provider-settings";
import {
  DEFAULT_EMBEDDING_LOCAL_SETTING,
  upgradeEmbeddingSetting,
} from "../utils/embedding-config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 设置快照是异构 JSON：各消费方按键取各自的 typed 形状（speech/embedding/plugin…），unknown 化会级联到全部读取点
type UserSetting = Record<string, any>;

/** 已退役、没有消费者的模型槽：播客生成交给播客插件后删除 */
const RETIRED_USAGE_SLOTS = ["podcastGeneration"];

/**
 * 合并旧判分分配（已有闪卡模型优先）并删除退役的模型槽；删除旧键后再次执行不产生变化。
 */
export function upgradeFlashcardModelSetting(setting: unknown): boolean {
  if (!setting || typeof setting !== "object" || Array.isArray(setting)) return false;
  const record = setting as Record<string, unknown>;
  const value = record.llmUsageSettings;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const retired = RETIRED_USAGE_SLOTS.filter(slot => Object.hasOwn(value, slot));
  if (!Object.hasOwn(value, "aiJudgement")) {
    if (!retired.length) return false;
    const usage = { ...value } as Record<string, unknown>;
    for (const slot of retired) delete usage[slot];
    record.llmUsageSettings = usage;
    return true;
  }
  const usage = { ...value } as Record<string, unknown>;
  for (const slot of retired) delete usage[slot];
  const legacy = usage.aiJudgement as { providerId?: unknown; modelId?: unknown } | null;
  if (
    !usage.flashcardGeneration &&
    legacy &&
    typeof legacy.providerId === "string" &&
    legacy.providerId.trim() &&
    typeof legacy.modelId === "string" &&
    legacy.modelId.trim()
  ) {
    usage.flashcardGeneration = { providerId: legacy.providerId, modelId: legacy.modelId };
  }
  delete usage.aiJudgement;
  record.llmUsageSettings = usage;
  return true;
}
export interface SettingChangedPayload {
  oldSetting: UserSetting;
  newSetting: UserSetting;
}

type SettingChangedListener = (payload: SettingChangedPayload) => void;

/**
 * 从「完整 JSON + 尾部残留」的文件里取出开头那个完整对象（并发写截断的典型形态：
 * 较短的新内容覆盖较长的旧内容，旧内容尾巴留在后面）。取不到返回 null。
 */
export const salvageLeadingJsonObject = (raw: string): Record<string, unknown> | null => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(raw.slice(0, index + 1));
          return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
};

class UserSettingModule {
  private backendServer: BackendWebSocketServer | null = null;
  private userSetting: UserSetting = {};
  private settingLoaded = false;
  private settingLoadPromise: Promise<UserSetting> | null = null;
  private settingChangeListeners: Set<SettingChangedListener> = new Set();
  /** 落盘串行链：并发写会互相截断文件（见 saveSetting） */
  private savingChain: Promise<void> = Promise.resolve();
  private saveSequence = 0;

  onSettingChanged(listener: SettingChangedListener): () => void {
    this.settingChangeListeners.add(listener);
    return () => {
      this.settingChangeListeners.delete(listener);
    };
  }

  async getSettingSnapshot(): Promise<UserSetting> {
    await this.ensureSettingLoaded();
    return { ...this.userSetting };
  }

  /** 只写该插件的配置，当前选用的服务不变。 */
  async updateProviderPlugin(
    group: "sync" | "imageBed",
    id: string,
    config: unknown
  ): Promise<void> {
    const snapshot = structuredClone(config);
    await this.updateSetting(current => ({
      ...current,
      [group]: {
        ...current[group],
        plugin: {
          id: current[group]?.plugin?.id ?? "",
          configurations: { ...current[group]?.plugin?.configurations, [id]: snapshot },
        },
      },
    }));
  }

  async updatePublishPlugin(id: string, config: unknown): Promise<void> {
    const snapshot = structuredClone(config);
    await this.updateSetting(current => ({
      ...current,
      publish: {
        ...current.publish,
        plugin: {
          ...current.publish?.plugin,
          configurations: { ...current.publish?.plugin?.configurations, [id]: snapshot },
        },
      },
    }));
  }

  async updateTTSPlugin(
    instanceId: string,
    pluginId: string,
    config: unknown,
    models: readonly { id: string; label?: string }[]
  ) {
    if (
      !Array.isArray(models) ||
      models.some(model => !model || typeof model.id !== "string" || !model.id.trim()) ||
      new Set(models.map(model => model.id)).size !== models.length
    )
      throw new Error("语音模型列表无效");
    const snapshot = structuredClone({ config, models });
    await this.updateSetting(current => {
      const providers: import("@/types/tts").TTSProviderSetting[] = Array.isArray(
        current.ttsProviders
      )
        ? current.ttsProviders
        : [];
      const index = providers.findIndex(
        item => item.id === instanceId && "pluginId" in item && item.pluginId === pluginId
      );
      if (index < 0) throw new Error("语音账号已删除或归属已变化");
      const usage = current.ttsUsageSettings?.default;
      const ttsUsageSettings =
        usage?.providerId === instanceId &&
        !snapshot.models.some(model => model.id === usage.modelId)
          ? {
              ...current.ttsUsageSettings,
              default: { ...usage, modelId: snapshot.models[0]?.id ?? "", voiceId: "" },
            }
          : current.ttsUsageSettings;
      return {
        ...current,
        ttsProviders: providers.map((provider, position) =>
          position === index ? { ...provider, ...snapshot } : provider
        ),
        ...(ttsUsageSettings ? { ttsUsageSettings } : {}),
      };
    });
  }

  /** 在线视频提供方每个插件一份配置，不改变其他插件的配置。 */
  async updateVideoPlugin(pluginId: string, config: unknown): Promise<void> {
    const snapshot = structuredClone(config);
    await this.updateSetting(current => ({
      ...current,
      onlineVideo: {
        ...current.onlineVideo,
        configurations: { ...current.onlineVideo?.configurations, [pluginId]: snapshot },
      },
    }));
  }

  /** 在线音频提供方每个插件一份配置，不改变其他插件的配置。 */
  async updateAudioPlugin(pluginId: string, config: unknown): Promise<void> {
    const snapshot = structuredClone(config);
    await this.updateSetting(current => ({
      ...current,
      onlineAudio: {
        ...current.onlineAudio,
        configurations: { ...current.onlineAudio?.configurations, [pluginId]: snapshot },
      },
    }));
  }

  /** 嵌入插件每个插件一份连接配置，不影响其他插件与当前选用。 */
  async updateEmbeddingPlugin(pluginId: string, config: unknown): Promise<void> {
    const snapshot = structuredClone(config);
    await this.updateSetting(current => ({
      ...current,
      embedding: {
        ...current.embedding,
        active: current.embedding?.active ?? null,
        local: current.embedding?.local ?? DEFAULT_EMBEDDING_LOCAL_SETTING,
        plugins: { ...current.embedding?.plugins, [pluginId]: { config: snapshot } },
      },
    }));
  }

  async updateImagePlugin(instanceId: string, pluginId: string, config: unknown, modelId: string) {
    if (typeof modelId !== "string" || !modelId.trim()) throw new Error("图片模型不能为空");
    const snapshot = structuredClone({ config, modelId });
    await this.updateSetting(current => {
      const imageGeneration = current.imageGeneration;
      const providers: import("@/types/imageGeneration").ImageProviderConfig[] = Array.isArray(
        imageGeneration?.providers
      )
        ? imageGeneration.providers
        : [];
      if (!providers.some(item => item.id === instanceId && item.pluginId === pluginId))
        throw new Error("图片账号已删除或归属已变化");
      return {
        ...current,
        imageGeneration: {
          ...imageGeneration,
          providers: providers.map(item =>
            item.id === instanceId && item.pluginId === pluginId ? { ...item, ...snapshot } : item
          ),
        },
      };
    });
  }

  private notifySettingChanged(payload: SettingChangedPayload) {
    this.settingChangeListeners.forEach(listener => {
      try {
        listener(payload);
      } catch (error) {
        console.error("[UserSettingModule] onSettingChanged listener error:", error);
      }
    });
  }

  private async ensureSettingLoaded() {
    if (this.settingLoaded) {
      return this.userSetting;
    }
    if (!this.settingLoadPromise) {
      this.settingLoadPromise = this.loadSetting()
        .then(async setting => {
          assertProviderSettingsShape(setting);
          if (upgradeFlashcardModelSetting(setting)) {
            await this.saveSetting(JSON.stringify(setting, null, 2));
          }
          this.userSetting = setting;
          this.settingLoaded = true;
          return setting;
        })
        .finally(() => {
          this.settingLoadPromise = null;
        });
    }
    return this.settingLoadPromise;
  }

  async init(backendServer: BackendWebSocketServer) {
    this.backendServer = backendServer;
    await this.ensureSettingLoaded();
    this.backendServer.addMessageHandler("set-user-setting", async (message: RpcRequestMessage) => {
      const { id, method } = message;
      const params = message.params as unknown;

      if (params && typeof params === "object") {
        let clientId: string | undefined;
        let payloadSetting: UserSetting | null = null;

        if (this.isSetUserSettingPayload(params)) {
          payloadSetting = params.setting;
          clientId = params.clientId;
        } else {
          payloadSetting = params as UserSetting;
        }

        if (payloadSetting) {
          await this.handleSetUserSetting(payloadSetting, clientId);
        }
      }

      const res: RpcResponseMessage = {
        type: RpcMessageType.Response,
        id,
        method,
        result: { Ok: true },
        error: null,
      };

      return res;
    });

    this.backendServer.addMessageHandler("get-user-setting", async (message: RpcRequestMessage) => {
      const { id, method } = message;
      const res: RpcResponseMessage = {
        type: RpcMessageType.Response,
        id,
        method,
        result: this.userSetting,
        error: null,
      };

      return res;
    });
  }

  handleSetUserSetting(newSettings: UserSetting, clientId?: string) {
    const snapshot = structuredClone(newSettings);
    return this.updateSetting(current => {
      // 语音账号由专用命令写入，旧窗口的整份设置不得覆盖它。
      if (current.speechInput === undefined) delete snapshot.speechInput;
      else snapshot.speechInput = current.speechInput;
      return snapshot;
    }, clientId);
  }

  async updateSetting(
    update: (current: UserSetting) => UserSetting,
    clientId?: string
  ): Promise<void> {
    await this.ensureSettingLoaded();
    const operation = this.savingChain
      .catch(() => undefined)
      .then(async () => {
        const previous = this.userSetting;
        const next = update(previous);
        upgradeFlashcardModelSetting(next);
        assertProviderSettingsShape(next);
        if (isEqual(previous, next)) return;
        await this.writeSettingFile(JSON.stringify(next, null, 2));
        this.userSetting = next;
        try {
          this.backendServer?.sendNotification("user-setting-changed", { setting: next, clientId });
        } catch (error) {
          console.error("[UserSettingModule] 设置已保存，但广播失败", error);
        }
        this.notifySettingChanged({ oldSetting: previous, newSetting: next });
      });
    this.savingChain = operation;
    return operation;
  }

  private async loadSetting() {
    const appDir = PathUtil.getAppDir();
    const settingPath = join(appDir, "setting.json");
    if (!(await fsExtra.pathExists(settingPath))) {
      await this.saveSetting(JSON.stringify(NEW_USER_SETTING));
    }
    const setting = await fs.readFile(settingPath, "utf-8");
    try {
      const parsedSetting = JSON.parse(setting);
      console.info("[UserSettingModule] 读取用户设置");
      if (upgradeEmbeddingSetting(parsedSetting)) {
        await this.saveSetting(JSON.stringify(parsedSetting, null, 2)).catch(error => {
          console.error("[UserSettingModule] 写入升级后的嵌入设置失败", error);
        });
      }
      return parsedSetting;
    } catch (e) {
      console.error("[UserSettingModule] 设置文件解析失败，尝试抢救", e);
      // 直接返回 {} 会让下一次保存把默认值写回去，等于静默清空用户全部设置：
      // 先留一份原始损坏文件，再尝试取出开头的完整 JSON 文档（并发写残留的典型形态）
      const backupPath = join(appDir, `setting.json.corrupt-${Date.now()}.bak`);
      await fs.writeFile(backupPath, setting, "utf-8").catch(error => {
        console.error("[UserSettingModule] 备份损坏设置失败", error);
      });
      const salvaged = salvageLeadingJsonObject(setting);
      if (salvaged) {
        // 抢救出的对象升级后随本路径的 saveSetting 一并落盘
        upgradeEmbeddingSetting(salvaged);
        assertProviderSettingsShape(salvaged);
        console.info("[UserSettingModule] 已从损坏文件抢救设置", {
          backupPath,
          keys: Object.keys(salvaged).length,
        });
        await this.saveSetting(JSON.stringify(salvaged, null, 2)).catch(() => undefined);
        return salvaged;
      }
      console.error("[UserSettingModule] 无法抢救设置文件，已保留备份", { backupPath });
      return {};
    }
  }

  /**
   * 落盘设置。**必须串行 + 独占临时文件**：多窗口同时改设置时，共用固定 tmp 路径的并发写会
   * 互相截断（较短的新内容覆盖较长的旧内容后留下旧尾巴），产出无法解析的 setting.json，
   * 并伴随大量 rename ENOENT（前一次已把 tmp 移走）。事故记录见交接文档坑 16。
   */
  private async saveSetting(setting: string) {
    this.savingChain = this.savingChain
      .catch(() => undefined)
      .then(() => this.writeSettingFile(setting));
    return this.savingChain;
  }

  private async writeSettingFile(setting: string) {
    const appDir = PathUtil.getAppDir();
    const settingPath = join(appDir, "setting.json");
    // 独占临时名：即便有别的进程/历史遗留在写，也不会共用同一个 tmp
    const tempPath = join(appDir, `setting.json.${process.pid}.${++this.saveSequence}.tmp`);
    try {
      await fs.writeFile(tempPath, setting, "utf-8");
      await fs.rename(tempPath, settingPath);
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      console.error("[UserSettingModule] 保存用户设置失败", error);
      throw error;
    }
  }

  private isSetUserSettingPayload(
    params: object
  ): params is { setting: UserSetting; clientId?: string } {
    return Object.prototype.hasOwnProperty.call(params, "setting");
  }
}

export default new UserSettingModule();

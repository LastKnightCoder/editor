import { normalizeLanguagePreference, type LanguagePreference } from "@tau/shared/language";
import { DEFAULT_WINDOW_FONT, type WindowFont } from "../../shared/window-font";
import { NEW_USER_SETTING } from "../../shared/new-user-setting";
import { create } from "zustand";
import { produce } from "immer";
import { merge } from "lodash";
import {
  type ImageBorderRadiusPreset,
  type ImageShadowPreset,
} from "@tau/editor/extensions/media/types";
import {
  DEFAULT_CODE_BLOCK_DISPLAY,
  type CodeBlockDisplayDefaults,
} from "@tau/editor/extensions/code-block/types";
import type { HighlightStyle } from "@tau/editor/extensions/text-formatting/types";
import { DEFAULT_PAGE_MARGIN, type PageMarginPreset } from "@/utils/pageMargin";

import type { TTSProviderSetting, TTSUsageConfig } from "@/types/tts";
import type { EmbeddingSetting } from "@/types/embedding";
import type { IPublishFaviconConfig } from "@/types/publish";
import type { ImageGenerationStoreShape } from "@/types/imageGeneration";

export enum EImageBed {
  Local = "local",
  Plugin = "plugin",
}

export enum ESync {
  Plugin = "plugin",
}

export enum EPublishProvider {
  Plugin = "plugin",
  Local = "local",
}

import type { LLMProviderSetting, LLMUsageConfigV2 } from "@/types/pi-llm";
import {
  DEFAULT_TOOL_PERMISSION_MODE,
  type ToolPermissionMode,
} from "@/services/tool-permission/mode";
import { useBackendWebsocketStore } from "./useBackendWebsocketStore";

/** 图片生成配置的完整性清洗：损坏结构兜底、剔除无效项、修正失效的当前提供商指向 */
const normalizeImageGenerationConfig = (setting: Partial<ISetting>): void => {
  const img = (setting as Partial<ISetting> & { imageGeneration?: unknown }).imageGeneration;
  if (!img || typeof img !== "object") {
    (setting as { imageGeneration?: ImageGenerationStoreShape }).imageGeneration = {
      currentProviderId: "",
      providers: [],
    };
    return;
  }
  const imageGeneration = img as ImageGenerationStoreShape;
  imageGeneration.providers = Array.isArray(imageGeneration.providers)
    ? imageGeneration.providers.filter(provider => Boolean(provider?.id))
    : [];
  if (
    typeof imageGeneration.currentProviderId !== "string" ||
    !imageGeneration.providers.some(provider => provider.id === imageGeneration.currentProviderId)
  ) {
    imageGeneration.currentProviderId = "";
  }
};

const normalizeTTSUsageConfig = (setting: ISetting): void => {
  setting.ttsProviders = Array.isArray(setting.ttsProviders)
    ? setting.ttsProviders
        .filter(provider => Boolean(provider?.id))
        // 手工编辑/损坏的 setting.json 可能缺 models，归一防止下游 some/length 抛错（启动路径无兜底）
        .map(provider => ({
          ...provider,
          models: Array.isArray(provider.models) ? provider.models : [],
        }))
    : [];
};

const normalizeLLMModelCapabilities = (setting: ISetting): void => {
  let repaired = 0;
  for (const provider of setting.llmProviders) {
    for (const model of provider.models) {
      const missingInput = !Array.isArray(model.input);
      const missingReasoning = typeof model.reasoning !== "boolean";
      if (missingInput) model.input = ["text"];
      if (missingReasoning) model.reasoning = false;
      if (missingInput || missingReasoning) repaired += 1;
    }
  }
  if (repaired > 0) console.warn("[SettingSync] 已补齐模型缺失的能力字段", { models: repaired });
};

export const mergeSettingWithDefaults = (setting: Partial<ISetting> | ISetting): ISetting => {
  const mergedSetting = structuredClone(defaultSetting);
  const imageGeneration = setting.imageGeneration ? structuredClone(setting.imageGeneration) : null;
  // 数组语义与 merge 的索引级深合并冲突，整体替换（同 imageGeneration 的处理理由）
  const ttsProviders = Array.isArray(setting.ttsProviders)
    ? structuredClone(setting.ttsProviders)
    : null;
  merge(mergedSetting, setting);
  for (const key of ["github", "s3"])
    delete (mergedSetting.publish as unknown as Record<string, unknown>)[key];
  // 旧缓存可能带已退役的 embeddingProvider 键，残留会在回传主进程时被写入边界拒绝
  delete (mergedSetting as unknown as Record<string, unknown>).embeddingProvider;
  if (!["local", "plugin"].includes(mergedSetting.publish.active))
    mergedSetting.publish.active = EPublishProvider.Local;
  if (imageGeneration) {
    mergedSetting.imageGeneration = imageGeneration;
  }
  if (ttsProviders) {
    mergedSetting.ttsProviders = ttsProviders;
  }
  mergedSetting.language = normalizeLanguagePreference(mergedSetting.language);
  normalizeImageGenerationConfig(mergedSetting);
  normalizeTransientSettingState(mergedSetting);
  normalizeTTSUsageConfig(mergedSetting);
  normalizeLLMModelCapabilities(mergedSetting);
  return mergedSetting;
};

export interface ISetting {
  language: LanguagePreference;
  speechInput?: import("@tau/asr").SpeechInputSetting;
  fontSetting: { -readonly [Key in keyof WindowFont]: WindowFont[Key] };
  appearance?: {
    image?: {
      borderRadius?: ImageBorderRadiusPreset;
      shadow?: ImageShadowPreset;
    };
    highlight?: {
      style?: HighlightStyle;
    };
    /** 代码块未单独设置时跟随的显示方式 */
    codeBlock?: CodeBlockDisplayDefaults;
    /** 壳层极光渐变背景；旧设置缺少开关时沿用开启状态 */
    backdrop?: {
      enabled?: boolean;
      /** 色团缓慢漂移；系统开启「减少动态效果」时始终静止 */
      motion?: boolean;
    };
    /** 正文左右留白档位：narrow / medium（默认）/ wide */
    pageMargin?: PageMarginPreset;
  };
  imageBed: {
    active: EImageBed;
    enableCompression: boolean;
    plugin?: { id: string; configurations: Record<string, unknown> };
  };
  sync: {
    active: ESync;
    version: number;
    autoSyncEnabled: boolean;
    /** 打开应用时后台静默检查云端更新（默认开启，仅轻提醒不阻塞） */
    checkUpdateOnLaunch?: boolean;
    /** 单文件大文件提醒阈值（MB），0 表示不限，缺省 50 */
    largeFileThresholdMB?: number;
    plugin?: { id: string; configurations: Record<string, unknown> };
  };
  database: {
    active: string;
    databases: Array<{
      name: string;
      version: number;
    }>;
  };
  transcription: Partial<import("../../shared/local-transcription").LocalTranscriptionSelection> & {
    translateToInterfaceLanguage?: boolean;
    /** 音频笔记转录完成后区分说话人（默认关） */
    diarizeSpeakers?: boolean;
    currentModel: string;
    downloadSource: "modelscope" | "huggingface";
    device: "cuda" | "cpu";
  };
  llmProviders: LLMProviderSetting[];
  /** TTS 服务商配置（多实例，对齐 llmProviders 模式） */
  ttsProviders: TTSProviderSetting[];
  /** TTS 当前用法：全局默认的提供商 + 模型 + 音色 */
  ttsUsageSettings: {
    default: TTSUsageConfig | null;
  };
  imageGeneration: ImageGenerationStoreShape;
  /** 通用工具权限模式：manual 手动确认 / acceptEdits 自动允许编辑 / bypass 跳过确认 */
  agentPermission: {
    mode: ToolPermissionMode;
  };
  /**
   * AI 执行命令用的 shell。空 = 自动检测（Windows 找 Git Bash，失败退 PowerShell）。
   * 只存用户覆盖：检测结果是本机事实，不入设置，免得换机器/重装后留个错路径。
   */
  agentShell: {
    path: string;
  };
  /**
   * AI 对话（对话页 / 停靠栏）的工作目录：新对话登记时以 defaultCwd 为准，之后每个对话各自记在目录行里。
   * 空 = 应用数据目录（~/.editor）。
   */
  agentWorkspace: {
    defaultCwd: string;
  };
  llmUsageSettings: {
    chat: LLMUsageConfigV2 | null;
    titleSummary: LLMUsageConfigV2 | null;
    webClip: LLMUsageConfigV2 | null;
    flashcardGeneration: LLMUsageConfigV2 | null;
    transcriptionOptimization: LLMUsageConfigV2 | null;
    speechInputRefinement: LLMUsageConfigV2 | null;
    videoSummary: LLMUsageConfigV2 | null;
    videoEbookRewrite: LLMUsageConfigV2 | null;
    vibeLearningImageDescription: LLMUsageConfigV2 | null;
    /** 笔记元信息（卡片 AI 标题、要点等）：配上即在后台处理全部笔记 */
    assistantMemory: LLMUsageConfigV2 | null;
    contentMetadata: LLMUsageConfigV2 | null;
    /** AI 洞见：在详情页点「AI 洞见」时对这一篇分析一次 */
    contentInsights: LLMUsageConfigV2 | null;
    inlineSuggestion: LLMUsageConfigV2 | null;
  };
  chatCompactionPercent?: number | null;
  inlineSuggestionShared: boolean;
  /** 嵌入模型（提供方模型）：active 为当前生效模型，未启用时为 null */
  embedding: EmbeddingSetting;
  /** 在线视频提供方插件配置，键为插件 ID，结构由插件定义。 */
  onlineVideo: {
    configurations: Record<string, unknown>;
  };
  /** 在线音频提供方插件配置，键为插件 ID，结构由插件定义。 */
  onlineAudio: {
    configurations: Record<string, unknown>;
  };
  misc: {
    webClip: {
      translateToChinese: boolean;
    };
    video: {
      autoCacheRemote: boolean;
    };
    image: {
      autoCacheRemote: boolean;
    };
    audio: {
      autoCacheRemote: boolean;
    };
    transcription: {
      segmentationLevel: "word" | "sentence";
      useLLMOptimization: boolean;
      enableLongVideoSegmentation: boolean; // 启用长视频分段转录（>30分钟）
    };
    update: {
      autoCheck: boolean;
    };
  };
  publish: {
    active: EPublishProvider;
    plugin: {
      id: string;
      configurations: Record<string, import("@tau/plugins").JsonValue>;
    };
    local: {
      basePath: string;
    };
    site: {
      templateId?: string;
      title: string;
      publicUrl: string;
      favicon?: IPublishFaviconConfig;
      /** 按模板 id 保存模板声明的站点字段取值 */
      fields: Record<string, Record<string, import("@tau/plugins").JsonValue>>;
    };
  };
}

interface IState {
  inited: boolean;
  setting: ISetting;
}

interface IActions {
  initSetting: () => Promise<void>;
  subscribeSettingNotifications: (clientId: string) => () => void;
  onFontSettingChange: (fontSetting: ISetting["fontSetting"]) => void;
  updateLLMUsageSetting: (
    feature: keyof ISetting["llmUsageSettings"],
    config: LLMUsageConfigV2 | null
  ) => void;
  updateTTSUsageSetting: (config: TTSUsageConfig | null) => void;
  setToolPermissionMode: (mode: ToolPermissionMode) => void;
  /** AI 执行命令用的 shell 路径（空串 = 交回自动检测） */
  setAgentShellPath: (path: string) => void;
  /** 新对话的默认工作目录（空串 = 应用数据目录） */
  setAgentDefaultCwd: (cwd: string) => void;
  setWebClipTranslateToChinese: (enabled: boolean) => void;
  setAutoCacheRemoteVideo: (enabled: boolean) => void;
  setAutoCacheRemoteImage: (enabled: boolean) => void;
  setAutoCacheRemoteAudio: (enabled: boolean) => void;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setCheckUpdateOnLaunch: (enabled: boolean) => void;
  setLargeFileThresholdMB: (thresholdMB: number) => void;
  setAutoCheckUpdate: (enabled: boolean) => void;
  setLongVideoSegmentationEnabled: (enabled: boolean) => void;
}

interface SettingNotificationPayload {
  setting: ISetting;
  clientId?: string;
}

const isSettingNotificationPayload = (payload: unknown): payload is SettingNotificationPayload => {
  return (
    typeof payload === "object" &&
    payload !== null &&
    "setting" in (payload as Record<string, unknown>)
  );
};

const SETTING_CACHE_KEY = "user-setting-cache";

const normalizeTransientSettingState = (setting: ISetting) => {
  // 第三方账号已全部随插件迁出（微信读书、发布、语音、在线视频等），旧 integration 整块丢弃不再保存
  delete (setting as { integration?: unknown }).integration;
  return setting;
};

export const buildPersistedSettingSnapshot = (setting: ISetting): ISetting => {
  return normalizeTransientSettingState(structuredClone(setting));
};

/**
 * 最近一次「由远端广播应用进来」的设置快照。
 *
 * 多窗口共用一份 setting.json：任一窗口改动 → 主进程保存并广播 → 其余窗口应用。
 * 若应用后各窗口的同步器再把它发回主进程，一次用户改动就会被放大成 N 次保存，
 * 且任意窗口间的细微差异都会变成永不收敛的来回写（实测 220 次发送放大成 3463 次保存，
 * 并把 setting.json 写坏，见交接文档坑 16）。所以远端来的快照不回灌。
 */
let lastRemoteAppliedSnapshotJson: string | null = null;

export const markRemoteSettingApplied = (setting: ISetting): void => {
  lastRemoteAppliedSnapshotJson = JSON.stringify(buildPersistedSettingSnapshot(setting));
};

/** 该快照是否正是刚刚从远端应用进来的（是则不该再发回去） */
export const isRemoteAppliedSnapshot = (snapshotJson: string): boolean =>
  lastRemoteAppliedSnapshotJson === snapshotJson;

const loadCachedSetting = (): Partial<ISetting> | null => {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const cached = window.localStorage.getItem(SETTING_CACHE_KEY);
    if (!cached) {
      return null;
    }
    return JSON.parse(cached) as Partial<ISetting>;
  } catch (error) {
    console.error("Failed to parse cached setting", error);
    return null;
  }
};

const persistSettingCache = (setting: ISetting) => {
  if (typeof window === "undefined") {
    return;
  }

  try {
    const persistedSetting = buildPersistedSettingSnapshot(setting);
    if (persistedSetting.speechInput) persistedSetting.speechInput.plugin.configurations = {};
    window.localStorage.setItem(SETTING_CACHE_KEY, JSON.stringify(persistedSetting));
  } catch (error) {
    console.error("Failed to persist cached setting", error);
  }
};

const initialState: IState = {
  inited: false,
  setting: {
    language: "zh-CN",
    fontSetting: { ...DEFAULT_WINDOW_FONT },
    appearance: {
      image: {
        borderRadius: "none",
        shadow: "none",
      },
      codeBlock: { ...DEFAULT_CODE_BLOCK_DISPLAY },
      backdrop: { enabled: true, motion: true },
      pageMargin: DEFAULT_PAGE_MARGIN,
    },
    imageBed: {
      active: EImageBed.Local,
      enableCompression: false,
    },
    sync: {
      active: ESync.Plugin,
      version: 1,
      autoSyncEnabled: false,
      checkUpdateOnLaunch: true,
      largeFileThresholdMB: 50,
    },
    database: {
      active: "",
      databases: [],
    },
    transcription: {
      currentModel: "faster-whisper-base",
      downloadSource: "modelscope",
      translateToInterfaceLanguage: true,
      device: "cuda",
    },
    llmProviders: [],
    ttsProviders: [],
    ttsUsageSettings: {
      default: null,
    },
    imageGeneration: {
      currentProviderId: "",
      providers: [],
    },
    agentPermission: {
      mode: DEFAULT_TOOL_PERMISSION_MODE,
    },
    agentShell: {
      path: "",
    },
    agentWorkspace: {
      defaultCwd: "",
    },
    llmUsageSettings: {
      chat: null,
      titleSummary: null,
      webClip: null,
      flashcardGeneration: null,
      transcriptionOptimization: null,
      speechInputRefinement: null,
      videoSummary: null,
      videoEbookRewrite: null,
      vibeLearningImageDescription: null,
      assistantMemory: null,
      contentMetadata: null,
      contentInsights: null,
      inlineSuggestion: null,
    },
    inlineSuggestionShared: false,
    embedding: {
      active: null,
      local: {
        source: "modelscope",
        devicePolicy: "auto",
        batchSize: 8,
      },
      plugins: {},
    },
    onlineVideo: {
      configurations: {},
    },
    onlineAudio: {
      configurations: {},
    },
    misc: {
      webClip: {
        translateToChinese: false,
      },
      video: {
        autoCacheRemote: true,
      },
      image: {
        autoCacheRemote: true,
      },
      audio: {
        autoCacheRemote: true,
      },
      transcription: {
        segmentationLevel: "sentence",
        useLLMOptimization: false,
        enableLongVideoSegmentation: true,
      },
      update: {
        autoCheck: true,
      },
    },
    publish: {
      active: EPublishProvider.Local,
      plugin: { id: "", configurations: {} },
      local: {
        basePath: "/",
      },
      site: {
        templateId: "",
        title: "",
        publicUrl: "",
        favicon: undefined,
        fields: {},
      },
    },
  },
};

const defaultSetting = structuredClone(initialState.setting);
initialState.setting = mergeSettingWithDefaults(loadCachedSetting() ?? NEW_USER_SETTING);

let registeredSettingNotificationClient:
  | ReturnType<typeof useBackendWebsocketStore.getState>["client"]
  | null = null;
let registeredSettingNotificationHandler: ((payload: unknown) => void) | null = null;

const useSettingStore = create<IState & IActions>((set, get) => ({
  ...initialState,
  subscribeSettingNotifications: (clientId: string) => {
    const client = useBackendWebsocketStore.getState().client;
    if (!client) {
      throw new Error("Client not initialized");
    }
    if (registeredSettingNotificationClient && registeredSettingNotificationHandler) {
      registeredSettingNotificationClient.unregisterNotificationHandler(
        "user-setting-changed",
        registeredSettingNotificationHandler
      );
    }

    const handleSettingChanged = (payload: unknown) => {
      if (!payload) {
        return;
      }

      let nextSetting: ISetting;
      let sourceClientId: string | undefined;

      if (isSettingNotificationPayload(payload)) {
        nextSetting = payload.setting;
        sourceClientId = payload.clientId;
      } else {
        nextSetting = payload as ISetting;
      }

      if (sourceClientId && sourceClientId === clientId) {
        return;
      }

      const mergedSetting = mergeSettingWithDefaults(nextSetting);
      console.info("[SettingSync] 应用远端设置", { sourceClientId: sourceClientId || "unknown" });
      // 先登记再写入：同步器据此跳过这一次，避免把远端广播原样发回去（见 markRemoteSettingApplied）
      markRemoteSettingApplied(mergedSetting);
      set({
        setting: mergedSetting,
      });
    };

    client.registerNotificationHandler("user-setting-changed", handleSettingChanged);
    registeredSettingNotificationClient = client;
    registeredSettingNotificationHandler = handleSettingChanged;
    return () => {
      client.unregisterNotificationHandler("user-setting-changed", handleSettingChanged);
      if (registeredSettingNotificationHandler === handleSettingChanged) {
        registeredSettingNotificationClient = null;
        registeredSettingNotificationHandler = null;
      }
    };
  },
  initSetting: async () => {
    const client = useBackendWebsocketStore.getState().client;
    if (!client) throw new Error("Client not initialized");
    try {
      const setting = (await client.sendRequest("get-user-setting", null)) as ISetting;
      const newSetting = mergeSettingWithDefaults(setting);
      console.info("[SettingSync] 初始化设置完成");
      set({
        setting: newSetting,
        inited: true,
      });
    } catch (e) {
      console.error("initSetting error", e);
    }
  },
  onFontSettingChange: fontSetting => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.fontSetting = fontSetting;
      }),
    });
  },
  setAgentShellPath: path => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.agentShell = { ...draft.agentShell, path };
      }),
    });
  },
  setAgentDefaultCwd: cwd => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.agentWorkspace = { ...draft.agentWorkspace, defaultCwd: cwd };
      }),
    });
  },
  setToolPermissionMode: mode => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.agentPermission = { ...draft.agentPermission, mode };
      }),
    });
  },
  updateLLMUsageSetting: (feature, config) => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.llmUsageSettings[feature] = config;
      }),
    });
  },
  setWebClipTranslateToChinese: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.misc.webClip.translateToChinese = enabled;
      }),
    });
  },
  setAutoCacheRemoteVideo: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.misc.video.autoCacheRemote = enabled;
      }),
    });
  },
  setAutoCacheRemoteImage: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.misc.image.autoCacheRemote = enabled;
      }),
    });
  },
  setAutoCacheRemoteAudio: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.misc.audio.autoCacheRemote = enabled;
      }),
    });
  },
  setAutoSyncEnabled: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.sync.autoSyncEnabled = enabled;
      }),
    });
  },
  setCheckUpdateOnLaunch: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.sync.checkUpdateOnLaunch = enabled;
      }),
    });
  },
  setLargeFileThresholdMB: thresholdMB => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.sync.largeFileThresholdMB = thresholdMB;
      }),
    });
  },
  setAutoCheckUpdate: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.misc.update.autoCheck = enabled;
      }),
    });
  },
  setLongVideoSegmentationEnabled: enabled => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        if (!draft.misc.transcription) {
          draft.misc.transcription = {
            segmentationLevel: "sentence",
            useLLMOptimization: false,
            enableLongVideoSegmentation: true,
          };
        }
        draft.misc.transcription.enableLongVideoSegmentation = enabled;
      }),
    });
  },
  updateTTSUsageSetting: config => {
    const { setting } = get();
    set({
      setting: produce(setting, draft => {
        draft.ttsUsageSettings.default = config;
      }),
    });
  },
}));

if (typeof window !== "undefined") {
  let prevSetting = useSettingStore.getState().setting;
  let prevPersistedSettingJson = JSON.stringify(buildPersistedSettingSnapshot(prevSetting));
  useSettingStore.subscribe(state => {
    if (state.setting === prevSetting) {
      return;
    }
    prevSetting = state.setting;
    const nextPersistedSetting = buildPersistedSettingSnapshot(state.setting);
    const nextPersistedSettingJson = JSON.stringify(nextPersistedSetting);
    if (nextPersistedSettingJson !== prevPersistedSettingJson) {
      prevPersistedSettingJson = nextPersistedSettingJson;
      persistSettingCache(state.setting);
    }
  });
}

export default useSettingStore;

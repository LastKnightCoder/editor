import { InitLayer, ModuleConfig } from "./types";

// 导入所有模块
import loggerModule from "../modules/logger";
import settingModule from "../modules/setting";
import resourceModule from "../modules/resource";
import fileModule from "../modules/file";
import extraModule from "../modules/extra";
import dataTableIoModule from "../modules/data-table-io";
import fetchModule from "../modules/fetch";
import pluginLocalModule from "../modules/plugin-local";
import { registerPluginSecrets } from "../modules/plugin-secrets";
import pluginPermissionsModule from "../modules/plugin-permissions";
import pluginServicesModule from "../modules/plugin-services";
import pluginBackendModule from "../modules/plugin-backend";
import serverModule from "../modules/server";
import databaseModule from "../modules/database";
import { initLocalContent } from "../modules/content-runtime/composition";
import collaborationModule from "../modules/collaboration";
import whiteboardDocumentsModule from "../modules/whiteboard-documents";
import piAiRuntimeModule from "../modules/pi-ai-runtime";
import piSessionHostModule from "../modules/pi-session-host";
import piSubagentsModule from "../modules/pi-subagents";
import modelUsageModule from "../modules/model-usage";
import pluginAiModule from "../modules/plugin-ai";
import browserCompanionModule from "../modules/browser-companion";
import mcpModule from "../modules/mcp";
import tailwindRuntimeModule from "../modules/tailwind-runtime";
import skillModule from "../modules/skill";
import onlineVideoCacheModule from "../modules/online-video-cache";
import remoteVideoCacheModule from "../modules/remote-video-cache";
import remoteAudioCacheModule from "../modules/remote-audio-cache";
import audioPeaksModule from "../modules/audio-peaks";
import onlineAudioCacheModule from "../modules/online-audio-cache";
import audioRecordingModule from "../modules/audio-recording";
import speakerDiarizationModule from "../modules/speaker-diarization";
import remoteImageCacheModule from "../modules/remote-image-cache";
import publishModule from "../modules/publish";
import publicShareModule from "../modules/public-share";
import { initNotificationLocale } from "../modules/notification-locale";
import todoReminderModule from "../modules/todo-reminder";
import holidayServiceModule from "../modules/holiday-service";
import pdfMetadataLookupModule from "../modules/pdf-metadata-lookup";
import transcriptionModule from "../modules/transcription";
import speechInputModule from "../modules/speech-input";
import modelDownloaderModule from "../modules/model-downloader";
import markitdownModule from "../modules/markitdown";
import embeddingModelManager from "../modules/embedding-model-manager";
import vibeLearningDBManager from "../modules/vibe-learning-db";
import vibeLearningIndexQueue from "../modules/vibe-learning-index-queue";
import { registerPPTWorkspace } from "../modules/ppt-workspace";
import videoNoteIndexDBManager, { audioNoteIndexDBManager } from "../modules/video-note-index-db";
import videoNoteIndexQueue, { audioNoteIndexQueue } from "../modules/video-note-index-queue";
import mainContentFtsIndexQueue from "../modules/main-content-fts-index-queue";
import domainEventsModule from "../modules/domain-events";
import mainContentVecIndexQueue from "../modules/main-content-vec-index-queue";
import embeddingIndexOrchestrator from "../modules/embedding-index-orchestrator";
import knowledgeMapBuilder from "../modules/knowledge-map-builder";
import entityContextModule from "../modules/entity-context";
import docTasksModule from "../modules/doc-tasks";
import taskAssistantModule from "../modules/task-assistant";
import contentAiQueueModule from "../modules/content-ai-queue";
import assistantMemoryModule from "../modules/assistant-memory";
import contentInsightsModule from "../modules/content-insights";
import inlineSuggestionsModule from "../modules/inline-suggestions";
import composeGatherModule from "../modules/compose-gather";
import knowledgeInsightsModule from "../modules/knowledge-insights-module";
import updaterModule from "../modules/updater";
import pdfIndexQueue from "../modules/pdf-index-queue";
import ebookIndexQueue from "../modules/ebook-index-queue";
import pdfIndexOrchestrator from "../modules/pdf-index-orchestrator";
import telemetryModule from "../modules/telemetry";
import perfMonitorModule from "../modules/perf-monitor";
import appFeedbackModule from "../modules/app-feedback";

/**
 * 所有模块配置
 */
export const MODULE_CONFIGS: ModuleConfig[] = [
  // === IMMEDIATE 层：立即执行（窗口显示前必需） ===
  {
    name: "logger",
    layer: InitLayer.IMMEDIATE,
    init: async () => {
      await loggerModule.init();
    },
  },
  {
    name: "setting",
    layer: InitLayer.IMMEDIATE,
    dependencies: ["logger"],
    init: () => settingModule.init(),
  },
  {
    name: "notification-locale",
    layer: InitLayer.IMMEDIATE,
    dependencies: ["setting"],
    init: async () => initNotificationLocale(),
  },
  {
    name: "file",
    layer: InitLayer.IMMEDIATE,
    dependencies: ["logger"],
    init: () => fileModule.init(),
  },
  {
    name: "resource",
    layer: InitLayer.IMMEDIATE,
    dependencies: ["logger"],
    init: () => resourceModule.init(),
  },
  // === BACKGROUND 层：后台启动核心服务 ===
  {
    name: "plugin-backend",
    layer: InitLayer.BACKGROUND,
    dependencies: ["plugin-local", "plugin-permissions", "database"],
    init: () => pluginBackendModule.init(),
  },
  {
    name: "plugin-services",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => pluginServicesModule.init(),
  },
  {
    name: "server",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => serverModule.init(),
  },
  {
    name: "database",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "plugin-local"],
    init: () => databaseModule.init(),
  },
  {
    name: "main-content-fts-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => mainContentFtsIndexQueue.init(),
  },
  {
    name: "domain-events",
    layer: InitLayer.BACKGROUND,
    dependencies: ["database"],
    init: () => domainEventsModule.init(),
  },
  {
    name: "whiteboard-documents",
    layer: InitLayer.BACKGROUND,
    dependencies: ["database"],
    init: () => whiteboardDocumentsModule.init(),
  },
  {
    name: "local-content",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: async () => initLocalContent(),
  },
  {
    name: "collaboration",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "local-content"],
    init: () => collaborationModule.init(),
  },
  {
    name: "extra",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => extraModule.init(),
  },
  {
    name: "data-table-io",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => dataTableIoModule.init(),
  },
  { name: "fetch", layer: InitLayer.BACKGROUND, dependencies: [], init: () => fetchModule.init() },
  {
    name: "plugin-local",
    layer: InitLayer.BACKGROUND,
    dependencies: [],
    init: () => pluginLocalModule.init(),
  },
  {
    name: "plugin-secrets",
    layer: InitLayer.BACKGROUND,
    dependencies: [],
    init: registerPluginSecrets,
  },
  {
    name: "plugin-permissions",
    layer: InitLayer.BACKGROUND,
    dependencies: [],
    init: () => pluginPermissionsModule.init(),
  },

  // === 应用级能力：与窗口无关，随应用后台并行初始化 ===
  // 初始化只注册 handler/建目录，重活延后执行，不依赖窗口入口。

  // 渲染模块
  {
    name: "tailwind-runtime",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => tailwindRuntimeModule.init(),
  },
  {
    name: "skill",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => skillModule.init(),
  },

  // 缓存模块
  {
    name: "online-video-cache",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "resource", "server"],
    init: () => onlineVideoCacheModule.init(),
  },
  {
    name: "remote-video-cache",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "resource"],
    init: () => remoteVideoCacheModule.init(),
  },
  {
    name: "remote-audio-cache",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "resource"],
    init: () => remoteAudioCacheModule.init(),
  },
  {
    name: "online-audio-cache",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "resource"],
    init: async () => onlineAudioCacheModule.init(),
  },
  {
    name: "audio-recording",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: async () => audioRecordingModule.init(),
  },
  {
    name: "speaker-diarization",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: async () => speakerDiarizationModule.init(),
  },
  {
    name: "audio-peaks",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: async () => audioPeaksModule.init(),
  },
  {
    name: "remote-image-cache",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "resource"],
    init: () => remoteImageCacheModule.init(),
  },

  // AI 模块
  {
    name: "assistant-memory",
    layer: InitLayer.BACKGROUND,
    dependencies: ["database", "pi-ai"],
    init: () => assistantMemoryModule.init(),
  },
  {
    name: "plugin-ai",
    layer: InitLayer.BACKGROUND,
    dependencies: ["pi-ai", "model-usage"],
    init: async () => pluginAiModule.init(),
  },
  {
    // 模型用量审计（全局 usage.db）：pi-ai / pi-session 的采集点依赖它先就绪
    name: "model-usage",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => modelUsageModule.init(),
  },
  {
    name: "pi-ai",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "model-usage"],
    init: async () => {
      piAiRuntimeModule.init();
    },
  },
  {
    name: "inline-suggestions",
    layer: InitLayer.BACKGROUND,
    dependencies: ["setting", "pi-ai"],
    init: () => inlineSuggestionsModule.init(),
  },
  {
    name: "pi-session",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "model-usage", "database"],
    init: async () => {
      piSessionHostModule.init();
    },
  },
  {
    // 浏览器伴读：扩展经 /browser 直连主进程（配对授权 + scope），对话由主进程驱动 pi 宿主会话
    name: "pi-subagents",
    layer: InitLayer.BACKGROUND,
    dependencies: ["pi-session"],
    init: async () => {
      piSubagentsModule.init();
    },
  },
  {
    name: "browser-companion",
    layer: InitLayer.BACKGROUND,
    dependencies: ["server", "pi-session"],
    init: async () => {
      browserCompanionModule.init();
    },
  },
  {
    name: "mcp",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => mcpModule.init(),
  },
  {
    name: "speech-input",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => speechInputModule.init(),
  },
  {
    name: "transcription",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => transcriptionModule.init(),
  },
  {
    name: "model-downloader",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => modelDownloaderModule.init(),
  },
  {
    name: "markitdown",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => markitdownModule.init(),
  },
  {
    name: "embedding-model-manager",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => embeddingModelManager.init(),
  },

  // 集成模块
  {
    name: "publish",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "setting"],
    init: async () => {
      publishModule.init();
    },
  },
  {
    name: "public-share",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => publicShareModule.init(),
  },

  // 功能模块
  {
    name: "todo-reminder",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => todoReminderModule.init(),
  },
  {
    name: "holiday-service",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => holidayServiceModule.init(),
  },
  {
    name: "pdf-metadata-lookup",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: async () => pdfMetadataLookupModule.init(),
  },
  {
    name: "updater",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => updaterModule.init(),
  },

  // Vibe Learning 模块
  {
    name: "ppt-workspace",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: async () => {
      registerPPTWorkspace();
    },
  },
  {
    name: "vibe-learning-db",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => vibeLearningDBManager.init(),
  },
  {
    name: "vibe-learning-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "vibe-learning-db", "markitdown", "pi-ai"],
    init: () => vibeLearningIndexQueue.init(),
  },
  {
    name: "video-note-index-db",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => videoNoteIndexDBManager.init(),
  },
  {
    name: "video-note-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "video-note-index-db"],
    init: () => videoNoteIndexQueue.init(),
  },
  {
    name: "audio-note-index-db",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => audioNoteIndexDBManager.init(),
  },
  {
    name: "audio-note-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "audio-note-index-db"],
    init: () => audioNoteIndexQueue.init(),
  },
  {
    name: "knowledge-map-builder",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => knowledgeMapBuilder.init(),
  },
  {
    name: "entity-context",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => entityContextModule.init(),
  },
  {
    name: "doc-tasks",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => docTasksModule.init(),
  },
  {
    name: "task-assistant",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "doc-tasks"],
    init: () => taskAssistantModule.init(),
  },
  {
    name: "content-ai-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "pi-ai"],
    init: () => contentAiQueueModule.init(),
  },
  {
    name: "content-insights",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "pi-ai"],
    init: () => contentInsightsModule.init(),
  },
  {
    name: "compose-gather",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "pi-ai"],
    init: () => composeGatherModule.init(),
  },
  {
    name: "topic-insights",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "pi-ai", "knowledge-map-builder"],
    init: () => knowledgeInsightsModule.init(),
  },
  {
    name: "main-content-vec-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => mainContentVecIndexQueue.init(),
  },
  {
    name: "pdf-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => pdfIndexQueue.init(),
  },
  {
    name: "ebook-index-queue",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database"],
    init: () => ebookIndexQueue.init(),
  },
  {
    name: "embedding-index-orchestrator",
    layer: InitLayer.BACKGROUND,
    dependencies: [
      "logger",
      "database",
      "main-content-vec-index-queue",
      "vibe-learning-index-queue",
      "video-note-index-queue",
    ],
    init: () => embeddingIndexOrchestrator.init(),
  },
  {
    name: "pdf-index-orchestrator",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger", "database", "pdf-index-queue"],
    init: () => pdfIndexOrchestrator.init(),
  },
  {
    name: "telemetry",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => telemetryModule.init(),
  },
  {
    name: "perf-monitor",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => perfMonitorModule.init(),
  },
  {
    name: "app-feedback",
    layer: InitLayer.BACKGROUND,
    dependencies: ["logger"],
    init: () => appFeedbackModule.init(),
  },
];

/**
 * Desktop 编辑器服务注册表：组合各服务实现并注册到 token。
 * 与 getContentKit() 共用同一份注册项。
 */
import {
  IFetchService,
  IFileService,
  IOpenerService,
  IResourceService,
} from "@tau/shared/host-services";

import { type ServiceRegistration } from "@tau/editor";
import {
  IEditorSlots,
  IMediaActions,
  IMediaInsertSources,
  IVideoContentProviders,
} from "@tau/editor/extensions/media/services";
import { IHighlightStyle } from "@tau/editor/extensions/text-formatting";
import { ICodeBlockDisplay } from "@tau/editor/extensions/code-block";
import { IRuntimeStyleCompiler } from "@tau/shared/runtime-style";
import { desktopRuntimeStyleCompiler } from "./tailwindRuntime";
import { IOverlayBackDismiss } from "@tau/editor/api";
import { DesktopEditorOverlayDismiss } from "./editorOverlayDismiss";
import {
  desktopVideoContentProviders,
  getDesktopVideoInsertSources,
} from "@/editor-providers/videoProviders";
import { ttsInsertSource } from "@/editor-providers/TtsPanel";
import { getDesktopAudioInsertSources } from "@/editor-providers/audioProviders";
import { aiImageEditAction, aiImageInsertSource } from "@/editor-providers/AIImagePanel";
import { openWebInDock } from "@/features/web/openInDock";
import { desktopFetch } from "@/commands/fetch";
import { IDocTaskGroups } from "@/editor-extensions/doc-tasks/service";
import { desktopDocTaskGroups } from "./docTaskGroups";
import useSettingStore from "@/stores/useSettingStore";

import {
  desktopEditorSlots,
  desktopFileService,
  desktopResourceService,
} from "./editorServiceImplementations";

/** Desktop 的服务注册项：kit 与（过渡期的）registry 共用同一份 */
export const desktopEditorServices: ServiceRegistration = register => {
  register(IOverlayBackDismiss, { Layer: DesktopEditorOverlayDismiss });
  // 必选服务
  register(IResourceService, desktopResourceService);
  register(IFileService, desktopFileService);

  // 可选服务（desktop 全量提供）
  register(IRuntimeStyleCompiler, desktopRuntimeStyleCompiler);
  register(IOpenerService, {
    open: url => openWebInDock(url),
  });
  // 跨域请求经主进程 fetch 模块（网页书签读取网页信息）
  register(IFetchService, { fetch: desktopFetch });

  // UI 插槽
  register(IEditorSlots, desktopEditorSlots);

  // 勾选项里的 #项目 / 日期胶囊读写待办项目
  register(IDocTaskGroups, desktopDocTaskGroups);

  // 媒体内容源（视频 / 音频插件与远程直链的渲染与插入入口）；插件入口随启停增减
  register(IVideoContentProviders, desktopVideoContentProviders);
  register(IMediaInsertSources, () => [
    ...getDesktopVideoInsertSources(),
    ...getDesktopAudioInsertSources(),
    ttsInsertSource,
    aiImageInsertSource,
  ]);
  register(IMediaActions, [aiImageEditAction]);

  // 背景高亮笔触随外观设置切换，已打开的正文即时重绘
  register(IHighlightStyle, {
    get: () => useSettingStore.getState().setting.appearance?.highlight?.style,
    subscribe: listener => useSettingStore.subscribe(listener),
  });

  // 代码块的默认显示随外观设置切换，已打开的正文即时刷新
  register(ICodeBlockDisplay, {
    get: () => useSettingStore.getState().setting.appearance?.codeBlock,
    subscribe: listener => useSettingStore.subscribe(listener),
  });
};

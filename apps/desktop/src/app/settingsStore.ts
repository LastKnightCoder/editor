/**
 * 设置弹窗开闭态（壳层浮层）。
 *
 * open 属壳层 UI 状态（Sidebar 底部入口 / 命令面板 / Ctrl+, 多入口触发），
 * 故归 app 层——features 域之间禁止互引 store，features/settings 只消费本 store。
 * section（当前子页）持久化：重开设置回到上次所在分区。
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { SettingsSectionKey } from "@/features/settings/sections";

export type SettingsLocation = SettingsSectionKey;
export type VoiceTab = "transcription" | "tts" | "input";
export type LlmTab = "providers" | "assignment" | "permission" | "usage";

/**
 * 从「缺少前置条件」的提示跳进设置：focus 定位目标行（见 settingsRowId），
 * 落点滚到该行并短暂提示；reason 显示在页签下一行，ready 后 resume 回到原来的事。
 */
export interface SettingsArrival {
  focus?: string;
  reason?: string;
  /** 还没满足的条件（行的 focus 值）；全部满足后提示行转为就绪 */
  pending?: string[];
  readyText?: string;
  resumeLabel?: string;
  resume?: () => void;
}

/** 可被定位的设置行 DOM id；行组件把它挂到根元素上 */
export const settingsRowId = (focus: string) => `settings-row:${focus}`;
/** 大语言模型 › 功能分配 中某个功能行的 focus */
export const llmFeatureFocus = (feature: string) => `llm:${feature}`;
/** 语音转录里某个本地模型或程序下载行的 focus */
export const asrAssetFocus = (assetId: string) => `asr:${assetId}`;

export interface SettingsTarget extends SettingsArrival {
  section: SettingsLocation;
  voiceTab?: VoiceTab;
  llmTab?: LlmTab;
}

interface SettingsUiStore {
  voiceTab: VoiceTab;
  setVoiceTab: (tab: VoiceTab) => void;
  openTTSSettings: () => void;
  openSpeechInputSettings: () => void;
  llmTab: LlmTab;
  usagePluginId: string;
  openAIUsage: (pluginId?: string) => void;
  open: boolean;
  section: SettingsLocation;
  openSettings: (section?: SettingsLocation) => void;
  /** 打开到具体分区 / 页签 / 行；arrival 只活到关闭设置或手动切换分区 */
  openSettingsAt: (target: SettingsTarget) => void;
  arrival: (SettingsArrival & { section: SettingsLocation }) | null;
  clearArrival: () => void;
  /** 某个条件已满足（下载完成、选好模型），只对当前落点生效 */
  settleArrival: (focus: string) => void;
  closeSettings: () => void;
  setSection: (section: SettingsLocation) => void;
}

export const useSettingsStore = create<SettingsUiStore>()(
  persist(
    set => ({
      open: false,
      voiceTab: "transcription",
      setVoiceTab: voiceTab => set({ voiceTab }),
      openTTSSettings: () => set({ open: true, section: "voice", voiceTab: "tts" }),
      openSpeechInputSettings: () => set({ open: true, section: "voice", voiceTab: "input" }),
      llmTab: "providers",
      usagePluginId: "",
      openAIUsage: (pluginId = "") =>
        set({
          open: true,
          section: "llm",
          llmTab: "usage",
          usagePluginId: pluginId,
        }),
      section: "appearance",
      openSettings: section => set({ open: true, arrival: null, ...(section ? { section } : {}) }),
      openSettingsAt: ({ section, voiceTab, llmTab, ...arrival }) =>
        set({
          open: true,
          section,
          ...(voiceTab ? { voiceTab } : {}),
          ...(llmTab ? { llmTab } : {}),
          arrival: { ...arrival, section },
        }),
      arrival: null,
      clearArrival: () => set({ arrival: null }),
      settleArrival: focus =>
        set(s =>
          s.arrival?.pending?.includes(focus)
            ? { arrival: { ...s.arrival, pending: s.arrival.pending.filter(id => id !== focus) } }
            : {}
        ),
      closeSettings: () => set({ open: false, arrival: null }),
      setSection: section =>
        set(s => ({ section, arrival: s.arrival?.section === section ? s.arrival : null })),
    }),
    {
      name: "tau-settings-ui",
      partialize: s => ({ section: s.section }),
    }
  )
);

import { useSyncExternalStore } from "react";
import { getAudioProviders, subscribeAudioProviders } from "@/commands/plugin-audio";

/** 当前已启用的在线音频提供方（所有窗口一致）；ready 前列表可能尚不完整。 */
export const useAudioProviders = () =>
  useSyncExternalStore(subscribeAudioProviders, getAudioProviders);

/** 提供方显示名；插件未启用时退回 ID。 */
export function useAudioProviderName(providerId: string | undefined) {
  const { providers } = useAudioProviders();
  if (!providerId) return undefined;
  return providers.find(provider => provider.id === providerId)?.name ?? providerId;
}

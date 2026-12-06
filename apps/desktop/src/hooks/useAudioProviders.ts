import type { AudioProviderDefinition } from "@tau/plugins";
import { isElectron } from "@/electron";
import { isMainWindow } from "@/utils/window-role";
import { useMemo, useSyncExternalStore } from "react";
import { getAudioProviders, subscribeAudioProviders } from "@/commands/plugin-audio";
import { rendererAudioRegistry } from "@/app/plugins/video-bridge";

/** 当前已启用的在线音频提供方（所有窗口一致）；ready 前列表可能尚不完整。 */
export const useAudioProviders = () =>
  useSyncExternalStore(subscribeAudioProviders, getAudioProviders);

/** 提供方显示名；插件未启用时退回 ID。 */
export function useAudioProviderName(providerId: string | undefined) {
  const { providers } = useAudioProviders();
  if (!providerId) return undefined;
  return providers.find(provider => provider.id === providerId)?.name ?? providerId;
}

const subscribeRegistrations = (listener: () => void) => rendererAudioRegistry.onChange(listener);
const getRegistrations = () => rendererAudioRegistry.listRegistrations();

/** 当前窗口可用的音频选音提供方；辅助窗口使用主窗口广播的描述信息。 */
export function useAudioPickerProviders(): readonly {
  definition: Pick<AudioProviderDefinition, "id" | "name" | "icon" | "pickerSize">;
}[] {
  const local = useSyncExternalStore(subscribeRegistrations, getRegistrations, getRegistrations);
  const { providers } = useAudioProviders();
  const remote = useMemo(() => providers.map(provider => ({ definition: provider })), [providers]);
  return isElectron && !isMainWindow() ? remote : local;
}

/** 按插件 ID 读取音频提供方完整注册项；未注册或停用时返回 undefined。 */
export function useAudioPickerRegistration(providerId: string | undefined) {
  const registrations = useSyncExternalStore(
    subscribeRegistrations,
    getRegistrations,
    getRegistrations
  );
  if (!providerId) return undefined;
  return registrations.find(entry => entry.definition.id === providerId);
}

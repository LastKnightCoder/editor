import type { VideoProviderDefinition } from "@tau/plugins";
import { isElectron } from "@/electron";
import { isMainWindow } from "@/utils/window-role";
import { useMemo, useSyncExternalStore } from "react";
import { getVideoProviders, subscribeVideoProviders } from "@/commands/plugin-video";
import { rendererVideoRegistry } from "@/app/plugins/video-bridge";

/** 当前已启用的在线视频提供方（所有窗口一致）；ready 前列表可能尚不完整。 */
export const useVideoProviders = () =>
  useSyncExternalStore(subscribeVideoProviders, getVideoProviders);

/** 提供方显示名；插件未启用时退回 ID。 */
export function useVideoProviderName(providerId: string | undefined) {
  const { providers } = useVideoProviders();
  if (!providerId) return undefined;
  return providers.find(provider => provider.id === providerId)?.name ?? providerId;
}

const subscribePickerRegistry = (listener: () => void) => rendererVideoRegistry.onChange(listener);
const getPickerRegistrations = () => rendererVideoRegistry.listRegistrations();

/** 当前窗口可用的视频选片提供方；辅助窗口使用主窗口广播的描述信息。 */
export function useVideoPickerProviders(): readonly {
  definition: Pick<VideoProviderDefinition, "id" | "name" | "icon" | "pickerSize">;
}[] {
  const local = useSyncExternalStore(
    subscribePickerRegistry,
    getPickerRegistrations,
    getPickerRegistrations
  );
  const { providers } = useVideoProviders();
  const remote = useMemo(() => providers.map(provider => ({ definition: provider })), [providers]);
  return isElectron && !isMainWindow() ? remote : local;
}

/** 按插件 ID 读取当前窗口注册的视频选片提供方；停用或独立窗口返回 undefined。 */
export function useVideoPickerRegistration(providerId: string | undefined) {
  const registrations = useSyncExternalStore(
    subscribePickerRegistry,
    getPickerRegistrations,
    getPickerRegistrations
  );
  if (!providerId) return undefined;
  return registrations.find(entry => entry.definition.id === providerId);
}

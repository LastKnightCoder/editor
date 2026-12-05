import { comparePluginVersions, isPluginCategory } from "@tau/plugins/package";
import type { CenterHost } from "@tau/plugins/center";

export function catalogCategories(
  values: readonly unknown[],
  host?: Pick<CenterHost, "platform" | "appVersion" | "capabilities">
) {
  const hideAiCategory = host?.capabilities !== undefined && !host.capabilities.includes("ai");
  return values.filter(isPluginCategory).filter(category => {
    if (hideAiCategory && category === "ai") return false;
    // 旧桌面会把服务端的新分类直接送入本地词典，缺词时整个页面渲染失败。
    return (
      category !== "audio" ||
      host?.platform !== "desktop" ||
      comparePluginVersions(host.appVersion, "0.70.3") >= 0
    );
  });
}

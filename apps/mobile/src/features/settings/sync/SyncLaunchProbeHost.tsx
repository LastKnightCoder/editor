/**
 * 移动端启动与切回前台静默版本探活：
 * 只读一次极轻的 version.json，带 5 分钟冷却；离线或未配置时完全静默，
 * 仅在云端版本领先且尚未提醒过该版本时弹出轻提示。
 */

import { useEffect, useRef } from "react";
import { useAppContext } from "../../../app/AppContext";
import { waitForMobilePluginReady } from "../../../app/plugins/content";
import * as tauri from "../../../services/tauri";
import { toast } from "../../../components/toast";
import { syncTranslator, useSyncI18n } from "./i18n";

const PROBE_COOLDOWN_MS = 5 * 60 * 1000;

export function SyncLaunchProbeHost() {
  useSyncI18n();
  const { syncSettings } = useAppContext();
  const setting = syncSettings.safeSetting;
  const activeDatabase = setting?.database.active ?? "";
  const lastProbeAtRef = useRef(0);
  const notifiedVersionRef = useRef<string | null>(null);
  const runningRef = useRef(false);

  const checkEnabled = setting?.sync.checkUpdateOnLaunch !== false;
  const pluginId = setting?.sync.plugin?.id ?? "";
  const pluginConfig = pluginId ? setting?.sync.plugin?.configurations?.[pluginId] : undefined;
  const hasSyncTarget = Boolean(
    activeDatabase &&
    pluginId &&
    pluginConfig &&
    typeof pluginConfig === "object" &&
    Object.keys(pluginConfig).length > 0
  );

  useEffect(() => {
    if (!checkEnabled || !hasSyncTarget) return;
    let disposed = false;

    const probe = async () => {
      if (disposed || runningRef.current || syncSettings.isSyncing) return;
      const now = Date.now();
      if (now - lastProbeAtRef.current < PROBE_COOLDOWN_MS) return;
      runningRef.current = true;
      lastProbeAtRef.current = now;
      try {
        await waitForMobilePluginReady();
        if (disposed) return;
        const versions = await tauri.syncCheckVersions();
        if (disposed) return;
        if (versions.remoteVersion > versions.localVersion) {
          const key = `${versions.databaseName}:${versions.remoteVersion}`;
          if (notifiedVersionRef.current !== key) {
            notifiedVersionRef.current = key;
            toast({
              type: "info",
              text: syncTranslator.t("probe.remoteNewer", { remote: versions.remoteVersion }),
            });
          }
        }
      } catch {
        // 静默探活不打扰用户（离线、未就绪或配置异常均静默）
      } finally {
        runningRef.current = false;
      }
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void probe();
      }
    };

    void probe();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [checkEnabled, hasSyncTarget, activeDatabase, pluginId, syncSettings.isSyncing]);

  return null;
}

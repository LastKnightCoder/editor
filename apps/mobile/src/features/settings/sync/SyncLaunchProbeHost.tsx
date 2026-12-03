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

interface ProbeState {
  configuration: string;
  lastProbeAt: number | null;
  notifiedVersion: number | null;
  request: AbortController | null;
}

export function SyncLaunchProbeHost() {
  useSyncI18n();
  const { syncSettings } = useAppContext();
  const setting = syncSettings.safeSetting;
  const activeDatabase = setting?.database.active ?? "";
  const probes = useRef(new Map<string, ProbeState>());

  const checkEnabled = setting?.sync.checkUpdateOnLaunch !== false;
  const pluginId = setting?.sync.plugin?.id ?? "";
  const pluginConfig = pluginId ? setting?.sync.plugin?.configurations?.[pluginId] : undefined;
  const configuration = JSON.stringify(pluginConfig ?? null);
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
    const key = JSON.stringify([activeDatabase, pluginId]);
    let state = probes.current.get(key);
    if (!state || state.configuration !== configuration) {
      state = { configuration, lastProbeAt: null, notifiedVersion: null, request: null };
      probes.current.set(key, state);
    }
    const target = state;

    const probe = async () => {
      if (disposed || target.request || syncSettings.isSyncing) return;
      const now = Date.now();
      if (target.lastProbeAt !== null && now - target.lastProbeAt < PROBE_COOLDOWN_MS) return;
      const request = new AbortController();
      target.request = request;
      try {
        await waitForMobilePluginReady(request.signal, activeDatabase);
        if (disposed) return;
        target.lastProbeAt = Date.now();
        const versions = await tauri.syncCheckVersions();
        if (disposed || versions.databaseName !== activeDatabase) return;
        if (versions.remoteVersion > versions.localVersion) {
          if (target.notifiedVersion !== versions.remoteVersion) {
            target.notifiedVersion = versions.remoteVersion;
            toast({
              type: "info",
              text: syncTranslator.t("probe.remoteNewer", { remote: versions.remoteVersion }),
            });
          }
        }
      } catch {
        // 静默探活不打扰用户（离线、未就绪或配置异常均静默）
      } finally {
        if (target.request === request) target.request = null;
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
      if (target.request) {
        target.request.abort();
        target.request = null;
        target.lastProbeAt = null;
      }
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [
    checkEnabled,
    hasSyncTarget,
    activeDatabase,
    pluginId,
    configuration,
    syncSettings.isSyncing,
  ]);

  return null;
}

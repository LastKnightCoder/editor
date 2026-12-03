/**
 * 启动静默云端更新检查器：
 * - 不在启动时阻塞下载、不在退出时拦截关窗（整库快照同步下阻塞式自动同步体验过重）。
 * - 收到主进程 app:quitting 时立即回执，保证零等待退出。
 * - 启动时在后台轻探一次 version.json，仅当远端领先时弹出可忽略的通知卡，引导用户前往同步页拉取。
 */

import { useEffect, useMemo, useRef } from "react";
import { localDatabaseVersion } from "@tau/db-schema/sync-protocol";
import { autoSyncTranslator, useAutoSyncI18n } from "./i18n";
import { useDesktopPlugins } from "@/app/plugins/context";
import { useSettingsStore } from "@/app/settingsStore";
import useSettingStore from "@/stores/useSettingStore";
import { getRemoteDatabaseVersion, notifyAppQuittingReady } from "@/commands";
import { on, off } from "@/electron";
import { isSyncConfigured } from "@/utils/sync";
import { runUsageSync } from "@/services/usageSyncRunner";
import { appNotify } from "@/services/notifications/notify";

const REMOTE_UPDATE_NOTIFY_ID = "sync-remote-update";

const AutoSyncManager = () => {
  useAutoSyncI18n();
  const sync = useSettingStore(state => state.setting.sync);
  const database = useSettingStore(state => state.setting.database);
  const runtime = useDesktopPlugins();
  const isDevMode = process.env.NODE_ENV === "development";

  const activeDatabase = useMemo(
    () => database.databases.find(item => item.name === database.active),
    [database.active, database.databases]
  );
  const currentVersion = localDatabaseVersion(activeDatabase);
  const selectedId = sync.plugin?.id;
  const pluginState = runtime?.host.listPlugins().find(plugin => plugin.id === selectedId)?.state;
  const isConfigured = useMemo(() => isSyncConfigured(sync.active, sync), [sync]);
  const isReady = isConfigured && pluginState === "active";
  const shouldProbeOnLaunch = !isDevMode && isReady && (sync.checkUpdateOnLaunch ?? true);

  const probedKeyRef = useRef<string | null>(null);

  // 退出不再拦截同步，立即向主进程回执放行
  useEffect(() => {
    const handler = () => {
      void notifyAppQuittingReady();
    };
    on("app:quitting", handler);
    return () => off("app:quitting", handler);
  }, []);

  // 启动静默探活：仅读 version.json，离线或失败完全静默
  useEffect(() => {
    let canceled = false;
    if (!shouldProbeOnLaunch || !database.active) {
      return () => {
        canceled = true;
      };
    }

    const probeKey = `${database.active}:${selectedId ?? ""}`;
    if (probedKeyRef.current === probeKey) {
      return () => {
        canceled = true;
      };
    }
    probedKeyRef.current = probeKey;

    void runUsageSync();

    void (async () => {
      try {
        const { version: remoteVersion } = await getRemoteDatabaseVersion();
        if (canceled || remoteVersion <= currentVersion) return;
        appNotify({
          id: REMOTE_UPDATE_NOTIFY_ID,
          source: autoSyncTranslator.t("probe.source"),
          title: autoSyncTranslator.t("probe.title", { remote: remoteVersion }),
          body: autoSyncTranslator.t("probe.body", { local: currentVersion }),
          icon: "download",
          tone: "neutral",
          duration: 12000,
          actions: [
            {
              label: autoSyncTranslator.t("probe.later"),
              onClick: () => appNotify.dismiss(REMOTE_UPDATE_NOTIFY_ID),
            },
            {
              label: autoSyncTranslator.t("probe.openSync"),
              primary: true,
              reveal: true,
              onClick: () => {
                appNotify.dismiss(REMOTE_UPDATE_NOTIFY_ID);
                useSettingsStore.getState().openSettings("sync");
              },
            },
          ],
        });
      } catch {
        // 启动静默探活不打扰用户（离线或插件暂不可用时静默）
      }
    })();

    return () => {
      canceled = true;
    };
  }, [shouldProbeOnLaunch, database.active, selectedId, currentVersion]);

  return null;
};

export default AutoSyncManager;

import { mobilePluginState } from "../../../../app/plugins/content";
import { mobileLocaleSource } from "../../../../services/i18n";
import { syncTranslator } from "../i18n";
import { createStorageRuntime } from "../../__tests__/storageProviders";
import { MobilePluginsContext } from "../../../../app/plugins/context";
let storageRuntime: Awaited<ReturnType<typeof createStorageRuntime>>;
// 同步中心集成测试：经真实 router 入栈，覆盖状态卡主按钮（同步后顺带同步资源文件）、首次配置、出错、
// 服务列表页点选切换（先探测云端再确认）、服务页显式保存与连接测试、选择层与离开确认、资源文件行与整库覆盖。

import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageHost, RouterProvider, getNavigator } from "../../../../router";
import { AppContext, type AppContextValue } from "../../../../app/AppContext";
import type { ResourceSyncStatusFile, SettingCompat, SyncVersionResponse } from "../../../../types";
import "../../../cards/pages/home.page";
import "../../pages/settingsModule.page";
import "../../pages/syncProvider.page";
import "../../pages/syncProviders.page";

const tauriMock = vi.hoisted(() => ({
  syncCheckVersions: vi.fn(),
  selectPluginProvider: vi.fn(),
  savePluginProviderConfig: vi.fn(),
  resourceSyncPlan: vi.fn(),
}));
vi.mock("../../../../services/tauri", async importOriginal => ({
  ...(await importOriginal<object>()),
  syncCheckVersions: tauriMock.syncCheckVersions,
  selectPluginProvider: tauriMock.selectPluginProvider,
  savePluginProviderConfig: tauriMock.savePluginProviderConfig,
  resourceSyncPlan: tauriMock.resourceSyncPlan,
}));

const toastSpies = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() })
);
vi.mock("../../../../components/toast", () => ({ toast: toastSpies }));

function makeSetting(active: string, s3Configured = true): SettingCompat {
  return {
    database: { active: "data.db", databases: [] },
    imageBed: {
      active: "local",
      enableCompression: true,
      local: { path: "resources" },
      plugin: { id: "", configurations: {} },
    },
    sync: {
      active: "plugin",
      plugin: {
        id: `tau.sync-${active}`,
        configurations: {
          ...(s3Configured
            ? {
                "tau.sync-s3": {
                  bucket: "tau-sync",
                  region: "ap-southeast-1",
                  accessKeyId: "fixture",
                  secretAccessKey: "fixture",
                },
              }
            : {}),
          "tau.sync-github": {
            token: "fixture",
            owner: "d7hacx",
            repo: "tau-data",
            branch: "main",
            pathPrefix: "",
          },
        },
      },
    },
  } as unknown as SettingCompat;
}

type Harness = {
  app: AppContextValue;
  setting: () => SettingCompat;
};

function createApp(options: {
  setting: SettingCompat;
  versions: SyncVersionResponse | null;
  checkVersions?: () => Promise<SyncVersionResponse>;
  resourceStatusFile?: ResourceSyncStatusFile | null;
}): Harness {
  let setting = options.setting;
  tauriMock.selectPluginProvider.mockImplementation(async (_database, target, id) => {
    const section = target === "sync" ? "sync" : "imageBed";
    return {
      ...setting,
      [section]: {
        ...setting[section],
        active: id === "local" ? "local" : "plugin",
        plugin: {
          ...setting[section].plugin,
          id: id === "local" ? (setting[section].plugin?.id ?? "") : id,
        },
      },
    };
  });
  tauriMock.savePluginProviderConfig.mockImplementation(async (_database, target, id, config) => {
    const section = target === "sync" ? "sync" : "imageBed";
    return {
      ...setting,
      [section]: {
        ...setting[section],
        plugin: {
          ...setting[section].plugin,
          configurations: { ...setting[section].plugin?.configurations, [id]: config },
        },
      },
    };
  });
  const app = {
    syncSettings: {
      safeSetting: setting,
      isSavingSetting: false,
      isSyncing: false,
      updateSetting: vi.fn((updater: (prev: SettingCompat) => SettingCompat) => {
        setting = updater(setting);
      }),
      persistSetting: vi.fn(async () => ({ ok: true })),
    },
    bootstrap: {
      databases: { activeDatabase: "data.db", databases: [{ name: "data.db", version: 42 }] },
      versions: options.versions,
    },
    resourceSync: {
      progress: {
        totalFiles: 0,
        processedFiles: 0,
        currentFile: null,
        status: "idle",
        uploadCount: 0,
        downloadCount: 0,
        skippedCount: 0,
        errorCount: 0,
        startTime: null,
      },
      statusFile: options.resourceStatusFile ?? null,
      isResourceSyncing: false,
    },
    handleCreateDatabase: vi.fn(async () => {}),
    handleSwitchDatabase: vi.fn(async () => {}),
    handleSaveSetting: vi.fn(async () => {}),
    handleCheckVersions: vi.fn(
      options.checkVersions ??
        (async () =>
          options.versions ?? { databaseName: "data.db", localVersion: 0, remoteVersion: 0 })
    ),
    handleSyncUpload: vi.fn(async () => ({ ok: true, message: "上传成功，版本已更新" })),
    handleSyncDownload: vi.fn(async () => ({ ok: true, message: "下载成功" })),
    handleResourceSyncRefresh: vi.fn(async () => {}),
    handleResourceSyncStart: vi.fn(async () => ({ ok: true, message: "资源同步已启动" })),
    handleResourceSyncRetryFailed: vi.fn(async () => ({ ok: true, message: "重试已启动" })),
    handleResourceSyncCancel: vi.fn(async () => ({ ok: true, message: "已停止" })),
  } as unknown as AppContextValue;
  return { app, setting: () => setting };
}

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(app: AppContextValue): void {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <RouterProvider rootKey="home">
        <MobilePluginsContext.Provider value={storageRuntime}>
          <AppContext.Provider value={app}>
            <PageHost rootContent={<div data-testid="root" />} />
          </AppContext.Provider>
        </MobilePluginsContext.Provider>
      </RouterProvider>
    );
  });
}

const activePage = () => document.querySelector('[data-page-active="true"]');
const activeTitle = () => activePage()?.querySelector("h1")?.textContent ?? "";

function findButton(text: string, scope: ParentNode | null = document): HTMLElement | null {
  const nodes = [...(scope?.querySelectorAll("button, [role='button']") ?? [])] as HTMLElement[];
  return nodes.find(node => node.textContent?.includes(text)) ?? null;
}

async function click(element: HTMLElement | null): Promise<void> {
  expect(element).toBeTruthy();
  await act(async () => {
    element!.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor 超时");
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 25));
    });
  }
}

/** 进入同步中心并等待进入时的自动检查结束（检查期间主按钮禁用） */
async function openCenter(app: AppContextValue): Promise<void> {
  act(() => {
    getNavigator().push("settingsModule", { module: "database" });
  });
  await waitFor(() => activeTitle() === "同步");
  if (app.syncSettings.safeSetting?.sync.plugin?.configurations["tau.sync-s3"]) {
    await waitFor(
      () => (app.handleCheckVersions as ReturnType<typeof vi.fn>).mock.calls.length > 0
    );
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

describe("同步中心", () => {
  beforeEach(async () => {
    storageRuntime = await createStorageRuntime();
    vi.clearAllMocks();
    mobilePluginState.set({ phase: "ready", database: "data.db", message: "" });
    tauriMock.resourceSyncPlan.mockResolvedValue({
      thresholdMb: 50,
      normalUploadCount: 0,
      normalDownloadCount: 0,
      normalTotalBytes: 0,
      largePending: [],
    });
    window.history.replaceState(null, "");
  });

  afterEach(async () => {
    await storageRuntime.dispose();
    act(() => root?.unmount());
    host?.remove();
    document.body.innerHTML = "";
  });

  it("云端有更新时主按钮直接下载，进入页面自动检查一次", async () => {
    const versions = { databaseName: "data.db", localVersion: 127, remoteVersion: 131 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    mount(app);
    await openCenter(app);

    expect(app.handleCheckVersions).toHaveBeenCalled();
    expect(activePage()?.textContent).toContain("云端有更新");
    expect(activePage()?.textContent).toContain("tau-sync · ap-southeast-1");

    await click(findButton("下载更新", activePage()));
    await waitFor(() => (app.handleSyncDownload as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    expect(app.handleSyncUpload).not.toHaveBeenCalled();
    await waitFor(() => toastSpies.success.mock.calls.length > 0);
    expect(app.handleSyncDownload).toHaveBeenCalledExactlyOnceWith();
  });

  it("版本一致时「立即同步」先查版本再上传", async () => {
    const versions = { databaseName: "data.db", localVersion: 5, remoteVersion: 5 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    mount(app);
    await openCenter(app);
    expect(activePage()?.textContent).toContain("已是最新");

    await click(findButton("立即同步", activePage()));
    await waitFor(() => (app.handleSyncUpload as ReturnType<typeof vi.fn>).mock.calls.length > 0);
    expect(app.handleSyncDownload).not.toHaveBeenCalled();
    // 数据库完成后顺带同步资源文件
    await waitFor(
      () => (app.handleResourceSyncStart as ReturnType<typeof vi.fn>).mock.calls.length > 0
    );
  });

  it("进入时同时刷新资源账本，资源文件行给出待同步徽标", async () => {
    const versions = { databaseName: "data.db", localVersion: 5, remoteVersion: 5 };
    const file = (direction: string, syncStatus: "pending" | "synced" | "error") => ({
      syncStatus,
      syncDirection: direction,
      fileSize: 1024,
      lastSyncTime: null,
      errorMessage: null,
      retryCount: 0,
    });
    const { app } = createApp({
      setting: makeSetting("s3"),
      versions,
      resourceStatusFile: {
        provider: "s3",
        config: {},
        lastSyncTime: null,
        files: {
          "a.webp": file("upload", "pending"),
          "b.webp": file("download", "pending"),
          "c.webp": file("upload", "synced"),
        },
      },
    });
    mount(app);
    await openCenter(app);
    expect(app.handleResourceSyncRefresh).toHaveBeenCalled();
    const row = findButton("资源文件", activePage());
    expect(row?.textContent).toContain("3 个");
    expect(row?.textContent).toContain("2 个待同步");

    await click(row);
    await waitFor(() => activeTitle() === "资源文件");
    expect(activePage()?.textContent).toContain("有 2 个文件待同步");
  });

  it("资源全部成功时首页与详情页都明确显示结果", async () => {
    const { app } = createApp({
      setting: makeSetting("s3"),
      versions: { databaseName: "data.db", localVersion: 5, remoteVersion: 5 },
      resourceStatusFile: {
        provider: "plugin",
        config: {},
        lastSyncTime: null,
        files: Object.fromEntries(
          ["图片.webp", "附件.pdf"].map(name => [
            name,
            {
              syncStatus: "synced",
              syncDirection: null,
              fileSize: 1024,
              lastSyncTime: null,
              errorMessage: null,
              retryCount: 0,
            },
          ])
        ),
      },
    });
    mount(app);
    await openCenter(app);
    const row = findButton("资源文件", activePage());
    expect(row?.textContent).toContain("全部已同步");
    expect(row?.textContent).toContain("已同步 2 个");
    await click(row);
    await waitFor(() => activeTitle() === "资源文件");
    expect(activePage()?.textContent).toContain("图片.webp");
    expect(activePage()?.textContent).toContain("附件.pdf");
    expect(activePage()?.textContent).toContain("已同步 2 个");
  });

  it("资源后台整体失败时不能因旧账本为空而显示没有文件", async () => {
    const { app } = createApp({
      setting: makeSetting("s3"),
      versions: { databaseName: "data.db", localVersion: 5, remoteVersion: 5 },
    });
    app.resourceSync.progress = {
      ...app.resourceSync.progress,
      status: "error",
      errorMessage: "云端列表读取失败",
    };
    mount(app);
    await openCenter(app);
    const row = findButton("资源文件", activePage());
    expect(row?.textContent).toContain("同步异常");
    expect(row?.textContent).toContain("云端列表读取失败");
    await click(row);
    await waitFor(() => activeTitle() === "资源文件");
    expect(activePage()?.textContent).toContain("资源同步未完成");
    expect(activePage()?.textContent).not.toContain("还没有资源文件");
  });

  it("检查失败时错误留在状态卡上，并给出检查配置入口", async () => {
    const { app } = createApp({
      setting: makeSetting("s3"),
      versions: null,
      checkVersions: async () => {
        throw new Error("SYNC_CHECK_FAILED:403 拒绝访问");
      },
    });
    mount(app);
    await openCenter(app);
    await waitFor(() => activePage()?.textContent?.includes("连接失败") ?? false);
    expect(findButton("检查 S3 兼容存储 配置", activePage())).toBeTruthy();
    expect(findButton("重试", activePage())).toBeTruthy();
  });

  it("当前服务未配置时直接给服务选择，点选进入服务页", async () => {
    const { app } = createApp({ setting: makeSetting("s3", false), versions: null });
    mount(app);
    await openCenter(app);
    expect(activePage()?.textContent).toContain("在多台设备间同步");
    expect(app.handleCheckVersions).not.toHaveBeenCalled();

    await click(findButton("阿里云 OSS", activePage()));
    await waitFor(() => activeTitle() === "阿里云 OSS");
    expect(findButton("设为当前", activePage())?.hasAttribute("disabled")).toBe(true);
  });

  it("未配置云端时也能进入本机数据库并提交新库名", async () => {
    const { app } = createApp({ setting: makeSetting("s3", false), versions: null });
    mount(app);
    await openCenter(app);
    await click(findButton(syncTranslator.t("database"), activePage()));
    await click(findButton("新建", activePage()));
    await vi.waitFor(() =>
      expect(document.getElementById("create-database-name")).toBeInstanceOf(HTMLInputElement)
    );
    const input = document.getElementById("create-database-name") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        " 工作资料.DB "
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(findButton("创建并切换", document.body));
    expect(app.handleCreateDatabase).toHaveBeenCalledWith("工作资料.db");
  });

  it("服务列表点选：云端已有数据时先确认再切换", async () => {
    const versions = { databaseName: "data.db", localVersion: 131, remoteVersion: 131 };
    const harness = createApp({ setting: makeSetting("s3"), versions });
    tauriMock.syncCheckVersions.mockResolvedValue({
      databaseName: "data.db",
      localVersion: 131,
      remoteVersion: 118,
    });
    mount(harness.app);
    await openCenter(harness.app);

    await click(findButton("S3 兼容存储", activePage()));
    await waitFor(() => activeTitle() === "同步服务");
    expect(activePage()?.textContent).toContain("d7hacx · tau-data");
    expect(activePage()?.textContent).not.toContain("fixture");
    await click(findButton("GitHub 仓库", activePage()));
    await waitFor(() => document.body.textContent?.includes("改为同步到 GitHub 仓库？") ?? false);
    expect(harness.app.syncSettings.persistSetting).toHaveBeenCalled();
    expect(tauriMock.syncCheckVersions).toHaveBeenCalledWith("tau.sync-github");
    expect(harness.setting().sync.plugin?.id).toBe("tau.sync-s3");
    expect(document.body.textContent).toContain("用本机数据库覆盖云端");

    const confirm = [...document.querySelectorAll("button")].find(
      node => node.textContent?.trim() === "切换"
    );
    await click(confirm ?? null);
    expect(harness.setting().sync.plugin?.id).toBe("tau.sync-github");
    expect(toastSpies.success).toHaveBeenCalledWith("已改为同步到 GitHub 仓库");
  });

  it("服务列表的 ⓘ 进入服务页，不切换", async () => {
    const harness = createApp({ setting: makeSetting("s3"), versions: null });
    mount(harness.app);
    act(() => getNavigator().push("syncProviders", {}));
    await waitFor(() => activeTitle() === "同步服务");
    const info = activePage()?.querySelector<HTMLElement>('[aria-label="GitHub 仓库 配置"]');
    await click(info ?? null);
    await waitFor(() => activeTitle() === "GitHub 仓库");
    expect(tauriMock.syncCheckVersions).not.toHaveBeenCalled();
    expect(harness.setting().sync.plugin?.id).toBe("tau.sync-s3");
  });

  it("服务页「设为当前」：目标云端为空时直接切换，不弹确认", async () => {
    const harness = createApp({ setting: makeSetting("s3"), versions: null });
    tauriMock.syncCheckVersions.mockResolvedValue({
      databaseName: "data.db",
      localVersion: 131,
      remoteVersion: 0,
    });
    mount(harness.app);
    act(() => {
      getNavigator().push("syncProvider", { providerId: "tau.sync-github" });
    });
    await waitFor(() => activeTitle() === "GitHub 仓库");
    await click(findButton("设为当前", activePage()));
    await waitFor(() => harness.setting().sync.plugin?.id === "tau.sync-github");
    expect(document.body.textContent).not.toContain("改为同步到 GitHub 仓库？");
  });

  it("服务页显式保存后测试连接，失败时说明配置已保存且不改变选用", async () => {
    const harness = createApp({ setting: makeSetting("s3"), versions: null });
    tauriMock.syncCheckVersions.mockRejectedValue(new Error("SYNC_CHECK_FAILED:仓库不存在"));
    mount(harness.app);
    act(() => {
      getNavigator().push("syncProvider", { providerId: "tau.sync-github" });
    });
    await waitFor(() => activeTitle() === "GitHub 仓库");
    const save = findButton("保存", activePage());
    expect(save?.hasAttribute("disabled")).toBe(true);
    const input = activePage()!.querySelector<HTMLInputElement>('input[aria-label="目录"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "notes"
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(findButton("设为当前", activePage())?.hasAttribute("disabled")).toBe(true);
    await click(findButton("保存", activePage()));
    await waitFor(() => activePage()?.textContent?.includes("仓库不存在") ?? false);
    expect(activePage()?.textContent).toContain("配置已保存，但连接失败");
    expect(tauriMock.savePluginProviderConfig).toHaveBeenCalledWith(
      "data.db",
      "sync",
      "tau.sync-github",
      expect.objectContaining({ pathPrefix: "notes", token: "fixture" })
    );
    expect(harness.setting().sync.plugin?.configurations["tau.sync-github"]).toMatchObject({
      pathPrefix: "notes",
    });
    expect(harness.setting().sync.plugin?.id).toBe("tau.sync-s3");
  });

  it("选择字段推入全屏选择层，系统返回先关选择层；改仓库清空分支", async () => {
    const harness = createApp({ setting: makeSetting("s3"), versions: null });
    mount(harness.app);
    act(() => getNavigator().push("syncProvider", { providerId: "tau.sync-github" }));
    await waitFor(() => activeTitle() === "GitHub 仓库");
    expect(activePage()?.querySelector('[role="dialog"]')).toBeNull();
    await click(findButton("仓库", activePage()));
    await waitFor(() => document.body.textContent?.includes("tau-assets") ?? false);
    expect(document.body.textContent).toContain("选择仓库");
    await act(async () => {
      await getNavigator().goBack("android");
    });
    expect(activeTitle()).toBe("GitHub 仓库");
    expect(document.body.textContent).not.toContain("选择仓库");

    await click(findButton("仓库", activePage()));
    await waitFor(() => document.body.textContent?.includes("tau-assets") ?? false);
    await click(findButton("tau-assets"));
    expect(document.body.textContent).not.toContain("选择仓库");
    expect(findButton("仓库", activePage())?.textContent).toContain("tau-assets");
    expect(findButton("分支", activePage())?.textContent).toContain("请选择");
  });

  it("有未保存的修改时返回先确认，放弃后离开", async () => {
    const harness = createApp({ setting: makeSetting("s3"), versions: null });
    mount(harness.app);
    act(() => getNavigator().push("syncProvider", { providerId: "tau.sync-github" }));
    await waitFor(() => activeTitle() === "GitHub 仓库");
    const input = activePage()!.querySelector<HTMLInputElement>('input[aria-label="目录"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "x");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      await getNavigator().goBack("android");
    });
    await waitFor(() => document.body.textContent?.includes("放弃未保存的修改？") ?? false);
    expect(activeTitle()).toBe("GitHub 仓库");
    await click(findButton("放弃修改"));
    await waitFor(() => activeTitle() !== "GitHub 仓库");
    expect(tauriMock.savePluginProviderConfig).not.toHaveBeenCalled();
  });

  it("整库覆盖较新一侧时可执行，并在确认面板警示", async () => {
    const versions = { databaseName: "data.db", localVersion: 3, remoteVersion: 5 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    mount(app);
    await openCenter(app);
    await click(findButton("整库覆盖", activePage()));
    await waitFor(() => activeTitle() === "整库覆盖");

    const upload = findButton("以本机为准", activePage());
    expect(upload?.getAttribute("aria-disabled")).toBeNull();
    await click(upload);
    await waitFor(() => document.body.textContent?.includes("云端版本比本机新") ?? false);
  });

  it("切换语言保留同步页与数据库身份，不重复检查、同步、覆盖或资源操作", async () => {
    const original = mobileLocaleSource.getSnapshot();
    const versions = { databaseName: "data.db", localVersion: 7, remoteVersion: 7 };
    const harness = createApp({ setting: makeSetting("s3"), versions }),
      app = harness.app;
    const actions = {
      check: app.handleCheckVersions,
      upload: app.handleSyncUpload,
      download: app.handleSyncDownload,
      resourceRefresh: app.handleResourceSyncRefresh,
      resourceStart: app.handleResourceSyncStart,
      retry: app.handleResourceSyncRetryFailed,
      cancel: app.handleResourceSyncCancel,
      switchDatabase: app.handleSwitchDatabase,
      persist: app.syncSettings.persistSetting,
      update: app.syncSettings.updateSetting,
    };
    const calls = () =>
      Object.fromEntries(
        Object.entries(actions).map(([key, fn]) => [key, vi.mocked(fn).mock.calls.length])
      );
    try {
      await act(async () => mobileLocaleSource.setLocale("zh-CN"));
      mount(app);
      await act(async () => {
        getNavigator().push("settingsModule", { module: "database" });
      });
      await vi.waitFor(async () => {
        await act(() => Promise.resolve());
        expect(app.handleCheckVersions).toHaveBeenCalled();
      });
      const page = activePage(),
        setting = harness.setting(),
        before = calls();
      for (const locale of ["zh-TW", "en-US"]) {
        await act(async () => mobileLocaleSource.setLocale(locale));
        expect(activePage()).toBe(page);
        expect(harness.setting()).toBe(setting);
        expect(app.bootstrap.versions).toBe(versions);
        expect(calls()).toEqual(before);
        expect(tauriMock.syncCheckVersions).not.toHaveBeenCalled();
        expect(tauriMock.selectPluginProvider).not.toHaveBeenCalled();
        expect(tauriMock.savePluginProviderConfig).not.toHaveBeenCalled();
      }
      await click(findButton(syncTranslator.t("action.syncNow"), activePage()));
      expect(app.handleSyncUpload).toHaveBeenCalledExactlyOnceWith();
      expect(app.handleSyncDownload).not.toHaveBeenCalled();
      expect(vi.mocked(app.handleCheckVersions).mock.calls.length).toBe(before.check + 1);
    } finally {
      await act(async () => mobileLocaleSource.setLocale(original));
    }
  });

  it("下载换库期间等待对应插件就绪，规划失败不会静默启动资源", async () => {
    const versions = { databaseName: "data.db", localVersion: 1, remoteVersion: 2 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    mobilePluginState.set({ phase: "ready", database: "data.db", message: "" });
    tauriMock.resourceSyncPlan
      .mockReset()
      .mockRejectedValue(new Error("SYNC_PLUGIN_FAILED:规划不可用"));
    vi.mocked(app.handleSyncDownload).mockImplementation(async () => {
      mobilePluginState.set({ phase: "starting", database: "data.db", message: "" });
      return {
        ok: true,
        message: "下载成功",
        databaseName: "data.db",
        localVersion: 2,
        remoteVersion: 2,
      };
    });
    mount(app);
    await openCenter(app);
    await click(findButton("下载更新", activePage()));
    expect(tauriMock.resourceSyncPlan).not.toHaveBeenCalled();
    expect(app.handleResourceSyncStart).not.toHaveBeenCalled();
    await act(async () =>
      mobilePluginState.set({ phase: "ready", database: "data.db", message: "" })
    );
    await vi.waitFor(() => expect(tauriMock.resourceSyncPlan).toHaveBeenCalledOnce());
    expect(app.handleResourceSyncStart).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(activePage()?.textContent).toContain("规划不可用"));
  });
  it("拉取后的大文件必须经用户勾选才进入资源启动参数", async () => {
    const versions = { databaseName: "data.db", localVersion: 1, remoteVersion: 2 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    tauriMock.resourceSyncPlan.mockResolvedValue({
      thresholdMb: 50,
      normalUploadCount: 0,
      normalDownloadCount: 0,
      normalTotalBytes: 0,
      largePending: [{ name: "selected.mp4", direction: "download", size: 86 * 1024 * 1024 }],
    });
    mount(app);
    await openCenter(app);
    await click(findButton("下载更新", activePage()));
    await vi.waitFor(() => expect(findButton("selected.mp4")).not.toBeNull());
    expect(app.handleResourceSyncStart).not.toHaveBeenCalled();
    await click(findButton("selected.mp4"));
    const confirm = [...document.querySelectorAll("button")].find(button =>
      button.textContent?.startsWith(syncTranslator.t("action.syncNow"))
    );
    await click(confirm ?? null);
    await vi.waitFor(() =>
      expect(app.handleResourceSyncStart).toHaveBeenCalledExactlyOnceWith({
        approvedLargeFiles: ["selected.mp4"],
        largeFileThresholdMb: 50,
      })
    );
  });

  // 回归：下载换库会触发 plugin-workspace-reset，重建期间 session 暂为 null、phase 为 starting；
  // 同步中心必须保留当前服务视图，不能短暂闪回「在多台设备间同步 / 原有配置已保留」引导页。
  it("下载换库重建插件会话期间不闪回未配置引导页，失败时才退回", async () => {
    const versions = { databaseName: "data.db", localVersion: 1, remoteVersion: 2 };
    const { app } = createApp({ setting: makeSetting("s3"), versions });
    let setRuntime: (next: typeof storageRuntime | null) => void = () => undefined;
    function RuntimeHarness({ children }: { children: ReactNode }) {
      const [current, setCurrent] = useState<typeof storageRuntime | null>(storageRuntime);
      setRuntime = setCurrent;
      return (
        <MobilePluginsContext.Provider value={current}>{children}</MobilePluginsContext.Provider>
      );
    }
    vi.mocked(app.handleSyncDownload).mockImplementation(async () => {
      mobilePluginState.set({ phase: "starting", database: "data.db", message: "" });
      setRuntime(null);
      return {
        ok: true,
        message: "下载成功",
        databaseName: "data.db",
        localVersion: 2,
        remoteVersion: 2,
      };
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(
        <RouterProvider rootKey="home">
          <RuntimeHarness>
            <AppContext.Provider value={app}>
              <PageHost rootContent={<div data-testid="root" />} />
            </AppContext.Provider>
          </RuntimeHarness>
        </RouterProvider>
      );
    });

    await openCenter(app);
    expect(activePage()?.textContent).toContain("S3 兼容存储");

    await click(findButton("下载更新", activePage()));
    expect(activePage()?.textContent).not.toContain("在多台设备间同步");
    expect(activePage()?.textContent).not.toContain("原有配置已保留");
    expect(activePage()?.textContent).toContain("S3 兼容存储");

    await act(async () => {
      setRuntime(storageRuntime);
      mobilePluginState.set({ phase: "ready", database: "data.db", message: "" });
    });
    await vi.waitFor(() => expect(tauriMock.resourceSyncPlan).toHaveBeenCalledOnce());
    expect(activePage()?.textContent).toContain("S3 兼容存储");
    expect(activePage()?.textContent).not.toContain("在多台设备间同步");

    // 会话真正失败而非启动中时，应退回未配置引导并提示保留原配置
    await act(async () => {
      setRuntime(null);
      mobilePluginState.set({ phase: "failed", database: "data.db", message: "boom" });
    });
    expect(activePage()?.textContent).toContain("在多台设备间同步");
    expect(activePage()?.textContent).toContain("原有配置已保留");
  });
});

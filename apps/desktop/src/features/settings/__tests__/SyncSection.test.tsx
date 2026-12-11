import { desktopLocaleSource } from "@/app/i18n/runtime";
import { syncTranslator } from "../sync/i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  download,
  getDatabasePath,
  closeDatabase,
  removeFile,
  getRemoteDatabaseVersion,
  upload,
  getResourceSyncSnapshot,
  retryFailedResourceSync,
  startResourceSync,
  refreshResourceSyncStatuses,
  scanLocalLargeResources,
  addResourceSyncBlacklist,
  planResourceSync,
} from "@/commands";
import { ResourceSyncStatus, type IFileSyncStatus, type ResourceSyncSnapshot } from "@/types";
import useSettingStore, { ESync } from "@/stores/useSettingStore";
import { SyncSection } from "../sections/SyncSection";
import {
  rememberDatabaseConnection,
  updateDatabaseConnection,
  invokingCommandScope,
} from "@/services/command-context";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

const mocks = vi.hoisted(() => ({
  pluginState: "active",
  pluginEnabled: true,
  sections: [] as unknown[],
  probe: vi.fn(async () => ({ version: 0 })),
}));
const libraries = vi.hoisted(() => ({
  read: vi.fn(),
  create: vi.fn(),
  detach: vi.fn(),
  open: vi.fn(),
  created: [] as LibraryLocation[],
  detached: new Set<string>(),
}));
vi.mock("@/commands/library-storage", () => ({
  readLibraryCatalog: libraries.read,
  createLibrary: libraries.create,
  detachLibrary: libraries.detach,
  openLibraryDirectory: libraries.open,
  readLibraryMoves: async () => ({ blocking: false, operations: [] }),
}));
vi.mock("@/commands/file", () => ({ selectFile: vi.fn() }));

vi.mock("@/commands", () => ({
  cancelResourceSync: vi.fn(async () => ({ ok: true })),
  getResourceSyncSnapshot: vi.fn(),
  retryFailedResourceSync: vi.fn(),
  startResourceSync: vi.fn(),
  refreshResourceSyncStatuses: vi.fn(),
  scanLocalLargeResources: vi.fn(async () => ({
    thresholdMB: 50,
    normalUploadCount: 0,
    normalTotalBytes: 0,
    largePending: [],
  })),
  planResourceSync: vi.fn(async () => ({
    thresholdMB: 50,
    normalUploadCount: 0,
    normalDownloadCount: 0,
    normalTotalBytes: 0,
    largePending: [],
  })),
  downloadSingleResourceFile: vi.fn(async () => ({ ok: true })),
  listLocalSkipDownloads: vi.fn(async () => []),
  addLocalSkipDownloads: vi.fn(async () => []),
  removeLocalSkipDownloads: vi.fn(async () => []),
  listResourceSyncBlacklist: vi.fn(async () => [{ id: 1, fileName: "big.mov" }]),
  addResourceSyncBlacklist: vi.fn(async (names: string[]) =>
    names.map((fileName, idx) => ({ id: idx + 1, fileName, createTime: 1, updateTime: 1 }))
  ),
  removeResourceSyncBlacklist: vi.fn(async () => []),
  clearResourceSyncBlacklist: vi.fn(async () => []),
  download: vi.fn(),
  upload: vi.fn(),
  getRemoteDatabaseVersion: vi.fn(async () => ({ version: 0 })),
  getDatabasePath: vi.fn(async (name: string) => `/data/${name}`),
  closeDatabase: vi.fn(),
  removeFile: vi.fn(),
}));
vi.mock("@/utils/sync", () => ({ isSyncConfigured: () => true }));
vi.mock("@/app/plugins/context", () => ({
  useDesktopPlugins: () => ({
    listSettings: () => mocks.sections,
    local: { owns: () => true, enabled: () => mocks.pluginEnabled },
    host: { listPlugins: () => [{ id: "test.sync", state: mocks.pluginState }] },
  }),
}));
vi.mock("@/services/storage-providers", async importOriginal => ({
  ...(await importOriginal<typeof import("@/services/storage-providers")>()),
  probeRemoteDatabaseVersion: mocks.probe,
}));
vi.mock("@/services/page-navigation", () => ({ openPage: vi.fn() }));
vi.mock("@/services/usageSyncRunner", () => ({ runUsageSync: vi.fn(async () => null) }));
vi.mock("@/app/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ openSettings: vi.fn(), closeSettings: vi.fn() }) },
}));
const file = (
  syncStatus: ResourceSyncStatus,
  extra: Partial<IFileSyncStatus> = {}
): IFileSyncStatus => ({
  retryCount: 0,
  errorMessage: null,
  syncStatus,
  syncDirection: "upload",
  fileSize: 2048,
  lastSyncTime: null,
  ...extra,
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
const render = () =>
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <SyncSection />
      </QueryClientProvider>
    )
  );
const text = () => container.textContent ?? "";
const button = (label: string) =>
  [...container.querySelectorAll("button")].find(b => b.textContent?.includes(label))!;

const providerSection = (pluginId: string, title: string) => ({
  key: `plugin:${pluginId}:sync`,
  mountId: 1,
  context: { pluginId },
  definition: {
    id: "sync",
    title,
    target: "sync",
    form: {
      groups: [
        {
          title: "存储位置",
          fields: [
            { key: "bucket", label: "Bucket", type: "text", summary: true },
            { key: "secret", label: "密钥", type: "secret" },
          ],
        },
      ],
    },
  },
});

beforeEach(() => {
  queryClient = new QueryClient();
  mocks.sections = [];
  libraries.created = [];
  libraries.detached.clear();
  libraries.read.mockReset().mockImplementation(async () => {
    const current: LibraryLocation[] = useSettingStore
      .getState()
      .setting.database.databases.map(item => ({
        name: item.name,
        id: "id-" + item.name,
        locationId: "location-" + item.name,
        sourceId: "fixture-source",
        root: "/data/" + item.name,
        layout: "directory",
        modelDirectories: {},
        historicalRoots: [],
      }));
    return {
      version: 1,
      revision: 1,
      defaultParent: "D:/databases",
      libraries: [
        ...new Map(
          [...current, ...libraries.created]
            .filter(item => !libraries.detached.has(item.name))
            .map(item => [item.name, item])
        ).values(),
      ],
    };
  });
  libraries.create.mockReset().mockImplementation(async request => {
    const name = request.name.endsWith(".db") ? request.name : request.name + ".db";
    const location: LibraryLocation = {
      name,
      id: "created-id",
      locationId: "created-location",
      sourceId: "created-source",
      root: request.parent + "/" + name.replace(/\.db$/, ""),
      layout: "directory",
      historicalRoots: [],
      modelDirectories: {},
    };
    libraries.created.push(location);
    return { location, retainedCandidates: [] };
  });
  libraries.detach.mockReset().mockImplementation(async name => {
    libraries.detached.add(name);
  });
  mocks.probe.mockReset().mockResolvedValue({ version: 0 });
  mocks.pluginState = "active";
  mocks.pluginEnabled = true;
  vi.mocked(upload).mockReset().mockResolvedValue(true);
  vi.mocked(download).mockReset().mockResolvedValue(true);
  vi.mocked(scanLocalLargeResources).mockReset().mockResolvedValue({
    thresholdMB: 50,
    normalUploadCount: 0,
    normalTotalBytes: 0,
    largePending: [],
  });
  vi.mocked(addResourceSyncBlacklist).mockClear();
  vi.mocked(getRemoteDatabaseVersion).mockReset();
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 0 });
  useSettingStore.setState(s => ({
    setting: {
      ...s.setting,
      sync: {
        ...s.setting.sync,
        active: ESync.Plugin,
        plugin: { id: "test.sync", configurations: { "test.sync": {} } },
      },
      database: { active: "data.db", databases: [{ name: "data.db", version: 1 }] },
    },
  }));
  vi.mocked(retryFailedResourceSync).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(startResourceSync).mockReset();
  vi.mocked(refreshResourceSyncStatuses).mockClear();
  vi.mocked(getResourceSyncSnapshot)
    .mockReset()
    .mockResolvedValue({
      progress: {
        status: "error",
        totalFiles: 3,
        processedFiles: 3,
        currentFile: null,
        startTime: 1,
        uploadCount: 2,
        downloadCount: 1,
        skippedCount: 1,
        errorCount: 1,
      },
      statusFile: {
        provider: "plugin",
        config: {},
        lastSyncTime: 1,
        files: {
          "broken.png": file(ResourceSyncStatus.Error, { errorMessage: "上传超时" }),
          "ok.png": file(ResourceSyncStatus.Synced),
          "new.pdf": file(ResourceSyncStatus.Synced, { syncDirection: "download" }),
          "both.txt": file(ResourceSyncStatus.Synced, { syncDirection: null }),
        },
      },
    });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
});

it("已启用插件仍在激活时等待，就绪后自动检查远程版本", async () => {
  mocks.pluginState = "activating";
  render();
  expect(text()).toContain("准备中");
  expect(button("检查").disabled).toBe(true);
  expect(button("同步到云端").disabled).toBe(true);
  await act(async () => {
    button("检查").click();
    button("同步到云端").click();
  });
  expect(getRemoteDatabaseVersion).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();

  mocks.pluginState = "active";
  render();
  await vi.waitFor(() => expect(getRemoteDatabaseVersion).toHaveBeenCalledOnce());
  expect(text()).not.toContain("准备中");
  expect(text()).not.toContain("检查失败");
  expect(button("检查").disabled).toBe(false);
});

it("插件激活失败不发起检查，恢复激活后自动检查", async () => {
  mocks.pluginState = "failed";
  render();
  expect(text()).toContain("插件不可用");
  expect(getRemoteDatabaseVersion).not.toHaveBeenCalled();
  mocks.pluginState = "active";
  render();
  await vi.waitFor(() => expect(getRemoteDatabaseVersion).toHaveBeenCalledOnce());
  expect(text()).not.toContain("插件不可用");
});

it("真实检查失败保留错误，手动检查成功后清除", async () => {
  vi.mocked(getRemoteDatabaseVersion).mockRejectedValueOnce(new Error("网络不可用"));
  render();
  await vi.waitFor(() => expect(text()).toContain("检查失败"));
  await act(async () => button("检查").click());
  await vi.waitFor(() => expect(getRemoteDatabaseVersion).toHaveBeenCalledTimes(2));
  expect(text()).not.toContain("检查失败");
});

it("云端存储直接显示上传下载明细，两端已有的文件展开后可查", async () => {
  render();
  await vi.waitFor(() => expect(text()).toContain("ok.png"));
  expect(text()).toContain("new.pdf");
  expect(text()).not.toContain("both.txt");
  const details = container.querySelector("details")!;
  await act(async () => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  expect(text()).toContain("both.txt");
});

it("同步服务列表只显示摘要，未配置不可选，切换前先探测云端", async () => {
  mocks.sections = [providerSection("test.sync", "S3"), providerSection("other.sync", "WebDAV")];
  useSettingStore.setState(s => ({
    setting: {
      ...s.setting,
      sync: {
        ...s.setting.sync,
        plugin: {
          id: "test.sync",
          configurations: {
            "test.sync": { bucket: "notes", secret: "x" },
            "other.sync": { bucket: "dav", secret: "y" },
            "third.sync": {},
          },
        },
      },
    },
  }));
  render();
  expect(text()).toContain("notes");
  expect(text()).not.toContain("x");
  const radios = [
    ...container.querySelectorAll<HTMLInputElement>('input[type="radio"][value$=".sync"]'),
  ];
  expect(radios.map(radio => radio.checked)).toEqual([true, false]);
  await act(async () => radios[1].click());
  await vi.waitFor(() =>
    expect(useSettingStore.getState().setting.sync.plugin?.id).toBe("other.sync")
  );
  expect(mocks.probe).toHaveBeenCalledWith("other.sync", { bucket: "dav", secret: "y" });
});

it("目标云端已有数据时确认后才切换", async () => {
  mocks.sections = [providerSection("test.sync", "S3"), providerSection("other.sync", "WebDAV")];
  mocks.probe.mockResolvedValue({ version: 5 });
  useSettingStore.setState(s => ({
    setting: {
      ...s.setting,
      sync: {
        ...s.setting.sync,
        plugin: {
          id: "test.sync",
          configurations: {
            "test.sync": { bucket: "notes", secret: "x" },
            "other.sync": { bucket: "dav", secret: "y" },
          },
        },
      },
    },
  }));
  render();
  const radios = [
    ...container.querySelectorAll<HTMLInputElement>('input[type="radio"][value$=".sync"]'),
  ];
  await act(async () => radios[1].click());
  await vi.waitFor(() => expect(document.body.textContent).toContain("改为同步到 WebDAV"));
  expect(useSettingStore.getState().setting.sync.plugin?.id).toBe("test.sync");
  const confirm = [...document.body.querySelectorAll("button")].find(
    node => node.textContent?.trim() === "切换"
  ) as HTMLButtonElement;
  await act(async () => confirm.click());
  expect(useSettingStore.getState().setting.sync.plugin?.id).toBe("other.sync");
});

it("统一同步先上传数据库再自动衔接资源同步，进行中锁定按钮并可单独停止资源", async () => {
  const previous = await vi.mocked(getResourceSyncSnapshot)({
    provider: "plugin",
    pluginId: "test.sync",
    config: {},
  });
  const idle: ResourceSyncSnapshot = {
    progress: { ...previous.progress, status: "idle", errorCount: 0 },
    statusFile: null,
  };
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue(idle);
  let finish!: () => void;
  vi.mocked(startResourceSync).mockImplementation(
    () =>
      new Promise(resolve => {
        finish = () => resolve({ ok: true });
      })
  );
  render();
  await vi.waitFor(() => expect(button("同步到云端").disabled).toBe(false));
  const syncButton = button("同步到云端");
  await act(async () => {
    syncButton.click();
  });
  await vi.waitFor(() => expect(startResourceSync).toHaveBeenCalledOnce());
  expect(upload).toHaveBeenCalledOnce();
  expect(syncButton.disabled).toBe(true);
  expect(button("仅停止资源传输").disabled).toBe(false);
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue({
    ...previous,
    progress: {
      ...previous.progress,
      status: "syncing",
      currentFile: "new.pdf",
      totalFiles: 2,
      processedFiles: 1,
    },
  });
  await vi.waitFor(
    () =>
      expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
        "50"
      ),
    { timeout: 2000 }
  );
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue(previous);
  await act(async () => finish());
  await vi.waitFor(() => expect(text()).toContain("上传超时"));
  expect(text()).toContain("new.pdf");
  expect(refreshResourceSyncStatuses).not.toHaveBeenCalled();
});

it("数据库上传后资源部分失败仍保留数据库结果，并展开失败资源及原因", async () => {
  const previous = await vi.mocked(getResourceSyncSnapshot)({
    provider: "plugin",
    pluginId: "test.sync",
    config: {},
  });
  if (!previous.statusFile) throw new Error("fixture status unavailable");
  const statusFile = previous.statusFile;
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue({
    progress: { ...previous.progress, status: "idle", errorCount: 0 },
    statusFile: null,
  });
  vi.mocked(startResourceSync).mockImplementation(async () => {
    vi.mocked(getResourceSyncSnapshot).mockResolvedValue({
      ...previous,
      statusFile: {
        ...statusFile,
        issues: [{ resource: "~/.editor/resources/../old.png", message: "引用指向目录外" }],
      },
    });
    return { ok: false, failedCount: 2, message: "部分资源同步失败" };
  });
  render();
  await vi.waitFor(() => expect(button("同步到云端").disabled).toBe(false));
  await act(async () => button("同步到云端").click());
  await vi.waitFor(() => expect(button("同步到云端").disabled).toBe(false));
  expect(upload).toHaveBeenCalledOnce();
  expect(vi.mocked(upload).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(startResourceSync).mock.invocationCallOrder[0]
  );
  expect(container.textContent).toContain("~/.editor/resources/../old.png");
  expect(container.textContent).toContain("引用指向目录外");
  expect(container.textContent).toContain("broken.png");
  expect(container.textContent).toContain("上传超时");
  expect(container.querySelector('[aria-expanded="true"]')).not.toBeNull();
  expect(refreshResourceSyncStatuses).not.toHaveBeenCalled();
});

it("首次发现超阈值大文件时弹出确认窗，跳过并记住后写入库级排除再执行两阶段同步", async () => {
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue({
    progress: {
      status: "idle",
      totalFiles: 0,
      processedFiles: 0,
      currentFile: null,
      startTime: null,
      uploadCount: 0,
      downloadCount: 0,
      skippedCount: 0,
      errorCount: 0,
    },
    statusFile: null,
  });
  vi.mocked(scanLocalLargeResources).mockResolvedValue({
    thresholdMB: 50,
    normalUploadCount: 3,
    normalTotalBytes: 3 * 1024 * 1024,
    largePending: [{ name: "demo.mp4", direction: "upload", size: 120 * 1024 * 1024 }],
  });
  vi.mocked(startResourceSync).mockResolvedValue({ ok: true });

  render();
  await vi.waitFor(() => expect(button("同步到云端").disabled).toBe(false));
  await act(async () => button("同步到云端").click());
  await vi.waitFor(() => expect(document.body.textContent).toContain("demo.mp4"));
  expect(upload).not.toHaveBeenCalled();

  const skipBtn = [...document.body.querySelectorAll("button")].find(b =>
    b.textContent?.includes("跳过大文件，立即同步其余内容")
  ) as HTMLButtonElement;
  await act(async () => skipBtn.click());
  await vi.waitFor(() => expect(startResourceSync).toHaveBeenCalledOnce());
  expect(addResourceSyncBlacklist).toHaveBeenCalledWith(["demo.mp4"]);
  expect(upload).toHaveBeenCalledOnce();
});

it("在云端存储筛出失败原因，可单独重试该文件", async () => {
  render();
  await vi.waitFor(() => expect(text()).toContain("broken.png"));
  act(() => container.querySelector<HTMLInputElement>('input[value="error"]')!.click());
  expect(text()).toContain("上传超时");
  expect(text()).not.toContain("ok.png");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="重试 broken.png"]')!.click()
  );
  expect(retryFailedResourceSync).toHaveBeenCalledWith(
    expect.objectContaining({ pluginId: "test.sync" }),
    "broken.png"
  );
});

it("本地数据库 Tab读取实际登记位置，其他库移出列表且保留磁盘文件", async () => {
  useSettingStore.setState(s => ({
    setting: {
      ...s.setting,
      database: {
        active: "notes.db",
        databases: [
          { name: "notes.db", version: 3 },
          { name: "work.db", version: 1 },
        ],
      },
    },
  }));
  render();
  const tab = container.querySelector('[role="tab"][data-tab="database"]') as HTMLButtonElement;
  expect(tab.textContent).toBe("本地数据库");
  await act(async () => tab.click());
  expect(tab.getAttribute("aria-selected")).toBe("true");
  expect(text()).toContain("当前数据库");
  await vi.waitFor(() => expect(text()).toContain("/data/notes.db"));
  const workAction = [...container.querySelectorAll("button")].find(item =>
    item.getAttribute("aria-label")?.includes("work")
  );
  if (!workAction) throw new Error("非当前库的更多操作未挂载");
  expect(
    [...container.querySelectorAll("button")].some(item =>
      item.getAttribute("aria-label")?.includes("notes")
    )
  ).toBe(false);
  const removals = vi.mocked(removeFile).mock.calls.length;
  await act(async () => workAction.click());
  const detachItem = [...document.querySelectorAll('[role="menuitem"]')].find(item =>
    item.textContent?.includes("移出列表")
  ) as HTMLElement | undefined;
  if (!detachItem) throw new Error("更多菜单里没有移出列表");
  await act(async () => detachItem.click());
  const confirm = [...document.querySelectorAll("button")].find(item =>
    item.textContent?.includes("移出列表")
  );
  if (!confirm) throw new Error("移出确认入口未挂载");
  await act(async () => confirm.click());
  await vi.waitFor(() =>
    expect(libraries.detach).toHaveBeenCalledWith("work.db", "location-work.db")
  );
  expect(useSettingStore.getState().setting.database.active).toBe("notes.db");
  expect(
    useSettingStore.getState().setting.database.databases.some(item => item.name === "work.db")
  ).toBe(false);
  expect(vi.mocked(removeFile).mock.calls.length).toBe(removals);
});

it("拉取远程后保留远程版本缓存", async () => {
  useSettingStore.setState(s => ({
    setting: {
      ...s.setting,
      database: {
        active: "data.db",
        databases: [{ name: "data.db", version: 1 }],
      },
    },
  }));
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 2 });
  vi.mocked(download).mockImplementation(async () => {
    useSettingStore.setState(s => ({
      setting: {
        ...s.setting,
        database: {
          ...s.setting.database,
          databases: [{ name: "data.db", version: 2 }],
        },
      },
    }));
    return true;
  });

  render();
  await vi.waitFor(() => {
    expect(
      [...container.querySelector("dl")!.querySelectorAll("dd")]
        .slice(0, 2)
        .map(node => node.textContent?.trim())
    ).toEqual(["1", "2"]);
  });

  await act(async () => button("拉取远程").click());
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
  const confirmButton = [...document.body.querySelectorAll("button")].find(
    node => node.textContent?.trim() === "下载"
  ) as HTMLButtonElement;
  await act(async () => confirmButton.click());

  await vi.waitFor(() => {
    expect(
      [...container.querySelector("dl")!.querySelectorAll("dd")]
        .slice(0, 2)
        .map(node => node.textContent?.trim())
    ).toEqual(["2", "2"]);
  });
});

it.each([1, 2])("本机版本为 %s 且云端为 V1 时，确认后仍能拉取远程", async localVersion => {
  useSettingStore.setState(state => ({
    setting: {
      ...state.setting,
      database: { active: "data.db", databases: [{ name: "data.db", version: localVersion }] },
    },
  }));
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 1 });
  render();
  await vi.waitFor(() => expect(button(syncTranslator.t("action.pull"))?.disabled).toBe(false));
  await act(async () => button(syncTranslator.t("action.pull")).click());
  expect(download).not.toHaveBeenCalled();
  const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(
    node => node.textContent?.trim() === syncTranslator.t("action.download")
  );
  if (!(confirm instanceof HTMLButtonElement)) throw new Error("下载确认入口缺失");
  await act(async () => confirm.click());
  await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
});

it("远程有更新时可确认后强制上传", async () => {
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 3 });
  vi.mocked(upload).mockResolvedValue(true);
  render();
  await vi.waitFor(() => expect(text()).toContain("远程有更新"));
  await act(async () => button("强制上传").click());
  expect(upload).not.toHaveBeenCalled();
  const confirm = [...document.body.querySelectorAll("button")].find(
    b => b.textContent?.trim() === "强制同步"
  )!;
  await act(async () => confirm.click());
  expect(upload).toHaveBeenCalledOnce();
});

it("切换语言保留建库草稿、光标和查询身份，主动创建时仍保存原始文件名", async () => {
  const original = desktopLocaleSource.getSnapshot();
  const counts = () => ({
    remote: vi.mocked(getRemoteDatabaseVersion).mock.calls.length,
    resources: vi.mocked(getResourceSyncSnapshot).mock.calls.length,
    path: vi.mocked(getDatabasePath).mock.calls.length,
    catalog: libraries.read.mock.calls.length,
    create: libraries.create.mock.calls.length,
    upload: vi.mocked(upload).mock.calls.length,
    download: vi.mocked(download).mock.calls.length,
    close: vi.mocked(closeDatabase).mock.calls.length,
    remove: vi.mocked(removeFile).mock.calls.length,
  });
  try {
    await act(async () => desktopLocaleSource.setLocale("zh-CN"));
    render();
    await vi.waitFor(() => expect(getRemoteDatabaseVersion).toHaveBeenCalled());
    const tab = container.querySelector<HTMLButtonElement>('[role="tab"][data-tab="database"]');
    if (!tab) throw new Error("本地数据库入口未挂载");
    await act(async () => tab.click());
    await vi.waitFor(() => expect(libraries.read).toHaveBeenCalled());
    await act(async () => button(syncTranslator.t("action.new")).click());
    const field = document.querySelector<HTMLInputElement>("#library-name");
    if (!field) throw new Error("建库草稿未挂载");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        field,
        "用户草稿.db"
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.focus();
      field.setSelectionRange(1, 4);
    });
    const setting = useSettingStore.getState().setting,
      before = counts(),
      keys = queryClient
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey);
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(document.querySelector("#library-name")).toBe(field);
      expect(field.value).toBe("用户草稿.db");
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4]);
      expect(tab.getAttribute("aria-selected")).toBe("true");
      expect(useSettingStore.getState().setting).toBe(setting);
      expect(counts()).toEqual(before);
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .map(query => query.queryKey)
      ).toEqual(keys);
    }
    const create = document.querySelector<HTMLButtonElement>('form button[type="submit"]');
    if (!create) throw new Error("创建入口未挂载");
    await act(async () => create.click());
    expect(libraries.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "用户草稿.db", parent: "D:/databases" })
    );
    expect(useSettingStore.getState().setting.database.active).toBe("用户草稿.db");
    expect(useSettingStore.getState().setting.database.databases).toContainEqual({
      name: "用户草稿.db",
      version: 0,
    });
  } finally {
    await act(async () => desktopLocaleSource.setLocale(original));
  }
});

it("切换语言保留进行中的数据库同步进度，不重发上传或重新检查", async () => {
  const original = desktopLocaleSource.getSnapshot();
  let finish: ((value: boolean) => void) | undefined;
  vi.mocked(upload).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  try {
    await act(async () => desktopLocaleSource.setLocale("zh-CN"));
    render();
    await vi.waitFor(() => expect(getRemoteDatabaseVersion).toHaveBeenCalled());
    await act(async () => button(syncTranslator.t("action.uploadCloud")).click());
    await act(async () =>
      vi.mocked(upload).mock.calls[0][0]?.onProgress?.({
        value: 31,
        status: { kind: "upload-database-progress", done: 42, total: 99 },
      })
    );
    const progress = container.querySelector('[role="progressbar"]'),
      before = {
        remote: vi.mocked(getRemoteDatabaseVersion).mock.calls.length,
        resources: vi.mocked(getResourceSyncSnapshot).mock.calls.length,
      },
      keys = queryClient
        .getQueryCache()
        .getAll()
        .map(query => query.queryKey);
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(container.querySelector('[role="progressbar"]')).toBe(progress);
      expect(progress?.getAttribute("aria-valuenow")).toBe("31");
      expect(button(syncTranslator.t("action.check")).disabled).toBe(true);
      expect(upload).toHaveBeenCalledTimes(1);
      expect(download).not.toHaveBeenCalled();
      expect({
        remote: vi.mocked(getRemoteDatabaseVersion).mock.calls.length,
        resources: vi.mocked(getResourceSyncSnapshot).mock.calls.length,
      }).toEqual(before);
      expect(
        queryClient
          .getQueryCache()
          .getAll()
          .map(query => query.queryKey)
      ).toEqual(keys);
    }
  } finally {
    await act(async () => {
      finish?.(true);
      await Promise.resolve();
      desktopLocaleSource.setLocale(original);
    });
  }
});

it("换库后的资源规划与传输使用新连接，原连接不再执行命令", async () => {
  rememberDatabaseConnection({ databaseName: "data.db", connectionId: "before-download" });
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 2 });
  vi.mocked(download).mockImplementation(async () => {
    updateDatabaseConnection({ databaseName: "data.db", connectionId: "after-download" });
    return true;
  });
  const connections: Array<string | undefined> = [];
  vi.mocked(planResourceSync).mockImplementationOnce(async () => {
    connections.push(invokingCommandScope()?.connectionId);
    return {
      thresholdMB: 50,
      normalUploadCount: 0,
      normalDownloadCount: 0,
      normalTotalBytes: 0,
      largePending: [],
    };
  });
  vi.mocked(startResourceSync).mockImplementationOnce(async () => {
    connections.push(invokingCommandScope()?.connectionId);
    return { ok: true };
  });
  render();
  await vi.waitFor(() => expect(button("拉取远程")).toBeDefined());
  await act(async () => button("拉取远程").click());
  const confirm = [...document.body.querySelectorAll("button")].find(
    node => node.textContent?.trim() === "下载"
  );
  if (!confirm) throw new Error("下载确认入口缺失");
  await act(async () => confirm.click());
  await vi.waitFor(() => expect(connections).toEqual(["after-download", "after-download"]));
});

it("资源比对的任务级失败保留可见错误，不能当成全部已同步", async () => {
  vi.mocked(getRemoteDatabaseVersion).mockResolvedValue({ version: 1 });
  const snapshot = await vi.mocked(getResourceSyncSnapshot)({
    provider: "plugin",
    pluginId: "test.sync",
    config: {},
  });
  vi.mocked(getResourceSyncSnapshot).mockResolvedValue({
    ...snapshot,
    progress: { ...snapshot.progress, status: "error", errorCount: 0, message: "资源清单读取失败" },
    statusFile: null,
  });
  render();
  await vi.waitFor(() =>
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("资源清单读取失败")
  );
});

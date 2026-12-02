import { desktopLocaleSource } from "@/app/i18n/runtime";
import { desktopImporters } from "@/app/plugins/importers";
import genericImporter from "@/importers/generic.importer";
import obsidianImporter from "@/importers/obsidian.importer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImportPlan, ImportResult, PlanDoc } from "@tau/content-import";
import { ImportDialog } from "../ImportDialog";

const importerSignal = new AbortController().signal;
desktopImporters.register("tau", genericImporter, importerSignal);
desktopImporters.register("tau", obsidianImporter, importerSignal);
vi.mock("@/services/content-importers", () => ({
  getImporters: desktopImporters.getSnapshot,
  subscribeImporters: desktopImporters.subscribe,
  prepareImporters: async () => {},
}));

const mocks = vi.hoisted(() => ({
  selectFile: vi.fn(),
  scanImport: vi.fn(),
  executeImport: vi.fn(),
  undoImport: vi.fn(),
  push: vi.fn(),
  isDirectory: vi.fn(),
  getProjectList: vi.fn(),
  getProjectTree: vi.fn(),
}));
vi.mock("@/commands", () => ({ selectFile: mocks.selectFile }));
vi.mock("@/commands/project", () => ({
  getProjectList: mocks.getProjectList,
  getProjectTree: mocks.getProjectTree,
}));
vi.mock("@/commands/file", () => ({
  isDirectory: mocks.isDirectory,
  readBinaryFile: vi.fn(),
  readTextFile: vi.fn(),
  readDirectory: vi.fn(),
  getDirectoryName: vi.fn(),
  getFileBaseName: vi.fn(),
  getHomeDir: async () => "/fixture",
  resolvePathFrom: vi.fn(),
}));
vi.mock("@/services/batch-import", () => ({
  scanImport: mocks.scanImport,
  executeImport: mocks.executeImport,
  undoImport: mocks.undoImport,
}));
vi.mock("@/page/PageProvider", () => ({
  usePage: () => ({ navigator: { push: mocks.push } }),
  useOverlayDismiss: () => undefined,
}));
vi.mock("@/stores/useSettingStore", () => {
  const state = {
    setting: { imageBed: { active: "local" }, database: { active: "db" } },
  };
  const hook = (selector: (s: typeof state) => unknown) => selector(state);
  hook.getState = () => state;
  return { default: hook };
});
// jsdom 没有布局尺寸，虚拟列表按全部行渲染
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 30,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 30,
      })),
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

const doc = (key: number, path: string, extra: Partial<PlanDoc> = {}): PlanDoc => ({
  key,
  path,
  title: path.replace(/^.*\//, "").replace(/\.md$/, ""),
  folder: path.split("/").slice(0, -1),
  sourceTags: [],
  notes: [],
  assetKeys: [],
  missingAssets: [],
  linkCount: 0,
  unresolvedLinks: [],
  ...extra,
});

const makePlan = (): ImportPlan => {
  const principle = doc(0, "读书/原则.md", {
    assetKeys: ["source:读书/img/a.png"],
    missingAssets: ["gone.png"],
  });
  const essay = doc(1, "随笔.md", { linkCount: 1 });
  return {
    source: {
      kind: "folder",
      name: "vault",
      rootPath: "/notes/vault",
      files: [],
      markers: [],
      has: () => false,
      session: "fixture",
      close: async () => {},
      snapshots: { load: vi.fn(), save: vi.fn() },
      readText: vi.fn(),
    },
    dialect: "tau:generic",
    docs: [principle, essay],
    tables: [],
    tree: [
      {
        key: 2,
        title: "读书",
        children: [{ key: 0, title: "原则", doc: principle, children: [] }],
      },
      { key: 1, title: "随笔", doc: essay, children: [] },
    ],
    assets: new Map([
      [
        "source:读书/img/a.png",
        {
          key: "source:读书/img/a.png",
          location: { kind: "source", path: "读书/img/a.png" },
          fileName: "a.png",
        },
      ],
    ]),
    otherFileCount: 3,
  };
};

const projectResult = (extra: Partial<ImportResult> = {}): ImportResult => ({
  target: "project",
  projectId: 7,
  entityIds: [],
  databaseIds: [],
  docCount: 1,
  assetCount: 1,
  linkCount: 0,
  warnings: [],
  issues: [],
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset());
  mocks.getProjectList.mockResolvedValue([]);
  mocks.getProjectTree.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

const button = (text: string | RegExp) =>
  [...document.querySelectorAll("button")].find(b => {
    const label = b.textContent?.trim() ?? "";
    return typeof text === "string" ? label.startsWith(text) : text.test(label);
  });
const click = (text: string | RegExp) =>
  act(async () => {
    const target = button(text);
    if (!target) throw new Error(`找不到按钮：${text}`);
    target.click();
  });
const checkbox = (label: string) =>
  document.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="${label}"]`);
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find(input =>
    input.closest("label")?.textContent?.includes(label)
  );

it("选文件夹后直接进入检查，取消勾选后只导入选中范围，结果页打开项目", async () => {
  mocks.selectFile.mockResolvedValue(["/notes/vault"]);
  mocks.scanImport.mockResolvedValue(makePlan());
  mocks.executeImport.mockResolvedValue({
    result: projectResult({
      issues: [{ kind: "missing-asset", path: "读书/原则.md", detail: "gone.png" }],
    }),
    recordId: "r1",
    historySaved: true,
  });
  const onClose = vi.fn();
  await act(async () => root.render(<ImportDialog request={{}} onClose={onClose} />));

  await click("选择文件夹");
  expect(mocks.scanImport).toHaveBeenCalledWith(
    "/notes/vault",
    expect.any(Function),
    expect.any(AbortSignal),
    undefined
  );
  // 默认去向是以来源命名的新项目
  expect(radio("新项目")?.checked).toBe(true);
  expect(button("导入 2 篇")?.disabled).toBe(false);

  await act(async () => checkbox("随笔")?.click());
  await click("导入 1 篇");

  const [, options] = mocks.executeImport.mock.calls[0];
  expect(options).toMatchObject({ target: "project", projectTitle: "vault" });
  expect([...options.selected]).toEqual([0]);
  expect(document.body.textContent).toContain("gone.png");

  await click("打开项目");
  expect(onClose).toHaveBeenCalled();
  expect(mocks.push).toHaveBeenCalledWith("project-detail", { id: 7 });
});

it("从卡片页拖入来源时挂载即扫描，去向固定为卡片", async () => {
  mocks.scanImport.mockResolvedValue(makePlan());
  mocks.executeImport.mockResolvedValue({
    result: projectResult({ target: "card", projectId: undefined }),
    historySaved: true,
  });
  await act(async () =>
    root.render(
      <ImportDialog request={{ target: "card", sourcePath: "/drop/x.zip" }} onClose={vi.fn()} />
    )
  );
  expect(mocks.scanImport).toHaveBeenCalledTimes(1);
  expect(mocks.scanImport.mock.calls[0][0]).toBe("/drop/x.zip");
  expect(document.querySelector('input[type="radio"][value="new-project"]')).toBeNull();
  await click("导入 2 张");
  expect(mocks.executeImport.mock.calls[0][1]).toMatchObject({
    target: "card",
  });
});

it("扫描失败与空来源原位说明，不出现导入按钮", async () => {
  mocks.selectFile.mockResolvedValue(["/x"]);
  mocks.scanImport.mockRejectedValueOnce(new Error("来源无法读取"));
  await act(async () =>
    root.render(<ImportDialog request={{ target: "article" }} onClose={vi.fn()} />)
  );
  await click("选择文件夹");
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("来源无法读取");
  expect(button(/^导入 /)).toBeUndefined();

  await click("换一个来源");
  mocks.scanImport.mockResolvedValueOnce({ ...makePlan(), docs: [], tree: [] });
  await click("选择文件夹");
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(button(/^导入 /)).toBeUndefined();
});

it("换格式用同一来源按指定格式重新检查", async () => {
  mocks.selectFile.mockResolvedValue(["/notes/vault"]);
  const plan = makePlan();
  mocks.scanImport.mockResolvedValueOnce(plan);
  mocks.scanImport.mockResolvedValueOnce({ ...plan, dialect: "tau:obsidian" });
  await act(async () => root.render(<ImportDialog request={{}} onClose={vi.fn()} />));
  await click("选择文件夹");

  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label^="更改格式"]')?.click()
  );
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(el =>
    el.textContent?.includes("Obsidian")
  );
  if (!item) throw new Error("格式菜单未展开");
  await act(async () => item.click());
  expect(mocks.scanImport).toHaveBeenLastCalledWith(
    "/notes/vault",
    expect.any(Function),
    expect.any(AbortSignal),
    "tau:obsidian"
  );
});

it("导入进行中不能关闭，停止需要确认且保留已导入部分", async () => {
  mocks.scanImport.mockResolvedValue(makePlan());
  let finish: (value: unknown) => void = () => {};
  let signal: AbortSignal | undefined;
  mocks.executeImport.mockImplementation(
    (_plan: ImportPlan, _options: unknown, hooks: { signal?: AbortSignal }) => {
      signal = hooks.signal;
      return new Promise(resolve => {
        finish = resolve;
      });
    }
  );
  const onClose = vi.fn();
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={onClose} />)
  );
  await click("导入 2 篇");
  await act(async () =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  );
  expect(onClose).not.toHaveBeenCalled();

  await click("停止");
  expect(signal?.aborted).toBe(false);
  await click("停止导入");
  expect(signal?.aborted).toBe(true);
  await act(async () =>
    finish({
      result: projectResult({ stopped: "canceled" }),
      recordId: "r1",
      historySaved: true,
    })
  );
  expect(document.body.textContent).toContain("已停止");
  expect(mocks.undoImport).not.toHaveBeenCalled();
});

it("语言变化不重启扫描、不丢项目名草稿与勾选，导入中不中断", async () => {
  const original = desktopLocaleSource.getSnapshot();
  const plan = makePlan();
  const closeSource = vi.fn(async () => undefined);
  plan.source.close = closeSource;
  let finishScan: (plan: ImportPlan) => void = () => {
    throw new Error("扫描尚未开始");
  };
  mocks.scanImport.mockImplementation(
    () =>
      new Promise<ImportPlan>(resolve => {
        finishScan = resolve;
      })
  );
  let finishImport: (value: unknown) => void = () => {
    throw new Error("导入尚未开始");
  };
  let importSignal: AbortSignal | undefined;
  mocks.executeImport.mockImplementation(
    (_plan: ImportPlan, _options: unknown, hooks: { signal?: AbortSignal }) => {
      importSignal = hooks.signal;
      return new Promise(resolve => {
        finishImport = resolve;
      });
    }
  );
  const onClose = vi.fn();
  try {
    await act(async () =>
      root.render(
        <ImportDialog
          request={{ target: "project", sourcePath: "/notes/vault" }}
          onClose={onClose}
        />
      )
    );
    const scanSignal = mocks.scanImport.mock.calls[0][2] as AbortSignal;
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(mocks.scanImport).toHaveBeenCalledTimes(1);
      expect(scanSignal.aborted).toBe(false);
    }
    await act(async () => finishScan(plan));
    const name = [...document.querySelectorAll<HTMLInputElement>("aside input")].find(
      el => el.value === "vault"
    );
    if (!name) throw new Error("项目名称输入未挂载");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        name,
        "我的项目草稿"
      );
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => checkbox("随笔")?.click());
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(name.isConnected).toBe(true);
      expect(name.value).toBe("我的项目草稿");
      expect(checkbox("随笔")?.checked).toBe(false);
      expect(mocks.scanImport).toHaveBeenCalledTimes(1);
    }
    await act(async () => desktopLocaleSource.setLocale("zh-CN"));
    await click("导入 1 篇");
    const [, options] = mocks.executeImport.mock.calls[0];
    expect(options.projectTitle).toBe("我的项目草稿");
    expect([...options.selected]).toEqual([0]);
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () => desktopLocaleSource.setLocale(locale));
      expect(importSignal?.aborted).toBe(false);
      expect(mocks.executeImport).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      expect(closeSource).not.toHaveBeenCalled();
    }
    await act(async () => finishImport({ result: projectResult(), historySaved: true }));
    expect(closeSource).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => desktopLocaleSource.setLocale(original));
  }
});

import { searchDocs } from "@/features/transfer/import/reviewModel";

it("keyboard ArrowDown transfers DOM focus to the next tree item", async () => {
  mocks.scanImport.mockResolvedValue(makePlan());
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={() => {}} />)
  );
  const rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  expect(rows.length).toBeGreaterThan(1);
  await act(async () => {
    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(document.activeElement).toBe(rows[1]);
});

it("source-level skipped warnings are inspectable before importing valid notes", async () => {
  const plan = makePlan();
  plan.diagnostics = [
    {
      sourceId: "locked-device-note",
      code: "apple-note-skipped",
      severity: "warning",
      skipped: true,
      message: "A password-protected source note was skipped",
    },
  ];
  mocks.scanImport.mockResolvedValue(plan);
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={() => {}} />)
  );
  const filter = [...document.querySelectorAll<HTMLButtonElement>("button")].find(node =>
    node.textContent?.includes("不能导入")
  );
  if (!filter) throw new Error("Skipped entries must be inspectable before import");
  await act(async () => filter?.click());
  expect(document.body.textContent).toContain("locked-device-note");
});

it("search can find a selected table by title", async () => {
  const plan = makePlan();
  plan.tables = [
    {
      path: "data/UniqueTable.csv",
      title: "UniqueTable",
      headers: ["name"],
      rowCount: 1,
      pageCount: 1,
    },
  ];
  mocks.scanImport.mockResolvedValue(plan);
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={() => {}} />)
  );
  const input = document.querySelector<HTMLInputElement>('[role="toolbar"] input');
  if (!input) throw new Error("Missing source search");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "UniqueTable"
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(
    [...document.querySelectorAll('[role="treeitem"]')].some(row =>
      row.textContent?.includes("UniqueTable")
    )
  ).toBe(true);
});

it("changing format after editing selection waits for confirmation", async () => {
  mocks.scanImport.mockImplementation(async () => makePlan());
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={() => {}} />)
  );
  await act(async () => checkbox("随笔")?.click());
  const format = document.querySelector<HTMLButtonElement>('button[aria-label^="更改格式"]');
  if (!format) throw new Error("Missing format picker");
  await act(async () => format.click());
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item =>
    item.textContent?.includes("Obsidian")
  );
  if (!choice) throw new Error("Missing different format");
  await act(async () => choice.click());
  expect(mocks.scanImport).toHaveBeenCalledTimes(1);
});

it("a pending file picker cannot begin a new source after dialog unmount", async () => {
  let resolvePicker: (paths: string[]) => void = () => {
    throw new Error("Picker not started");
  };
  mocks.selectFile.mockImplementation(
    () =>
      new Promise<string[]>(resolve => {
        resolvePicker = resolve;
      })
  );
  const plan = makePlan();
  const closeSource = vi.fn(async () => {});
  plan.source.close = closeSource;
  mocks.scanImport.mockResolvedValue(plan);
  await act(async () => root.render(<ImportDialog request={{}} onClose={() => {}} />));
  await click("选择文件夹");
  await act(async () => root.render(null));
  await act(async () => resolvePicker(["/late/source"]));
  expect(mocks.scanImport).not.toHaveBeenCalled();
});

it("virtualized search does not silently omit matching notes after 2000", () => {
  const source = Array.from({ length: 2200 }, (_, key) => doc(key, `matching-${key}.md`));
  const matches = searchDocs(source, "matching");
  expect(matches.some(item => item.key === 2199)).toBe(true);
});

it("a committed project with zero completed notes still offers undo", async () => {
  mocks.scanImport.mockResolvedValue(makePlan());
  const record = {
    id: "partial-project",
    database: "db",
    sourceId: "source-identity",
    runId: "partial-project",
    at: 1,
    sourceName: "vault",
    sourcePath: "/notes/vault",
    target: "project",
    projectId: 7,
    projectTitle: "vault",
    entityIds: [],
    databaseIds: [],
    docCount: 0,
    assetCount: 0,
    linkCount: 0,
    warnings: [],
    issues: [],
    stopped: "failed",
  };
  mocks.executeImport.mockResolvedValue({
    result: projectResult({
      docCount: 0,
      stopped: "failed",
      error: "Source changed after project creation",
    }),
    record,
    recordId: record.id,
    historySaved: true,
  });
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={() => {}} />)
  );
  await click("导入 2 篇");
  expect(button("撤销这次导入")?.disabled).toBe(false);
});

it("a table-only import opens databases instead of unrelated cards", async () => {
  const plan = makePlan();
  plan.docs = [];
  plan.tree = [];
  plan.tables = [{ path: "data.csv", title: "Data", headers: ["name"], rowCount: 1, pageCount: 1 }];
  mocks.scanImport.mockResolvedValue(plan);
  mocks.executeImport.mockResolvedValue({
    result: projectResult({ projectId: undefined, docCount: 0, databaseIds: [91] }),
    historySaved: true,
  });
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/data.csv" }} onClose={() => {}} />)
  );
  await click("导入 1 张表格");
  await click("查看数据库");
  expect(mocks.push).toHaveBeenCalledWith("databases");
});

it("late drop inspection cannot create an orphan source after the import dialog closes", async () => {
  let finishInspection: (value: boolean) => void = () => {
    throw new Error("Inspection not started");
  };
  mocks.isDirectory.mockImplementation(
    () =>
      new Promise<boolean>(resolve => {
        finishInspection = resolve;
      })
  );
  const plan = makePlan();
  const closeSource = vi.fn(async () => {});
  plan.source.close = closeSource;
  mocks.scanImport.mockResolvedValue(plan);
  const previous = window.electron;
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { ...previous, getPathForFile: () => "/late/drop.md" },
  });
  try {
    await act(async () => root.render(<ImportDialog request={{}} onClose={() => {}} />));
    const target = button("选择文件夹")?.parentElement?.parentElement;
    if (!target) throw new Error("Missing source drop area");
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files: [new File(["body"], "drop.md")] },
    });
    await act(async () => target.dispatchEvent(event));
    await act(async () => root.render(null));
    await act(async () => finishInspection(false));
    expect(mocks.scanImport).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(window, "electron", { configurable: true, value: previous });
  }
});

it("a local plugin importer whose ID ends in api remains available in the file picker", async () => {
  const controller = new AbortController();
  desktopImporters.register(
    "example.private",
    {
      id: "private-api",
      name: "Private local importer",
      extensions: ["privatefile"],
      detect: () => ({ confidence: "possible" }),
      async *scan() {
        yield* [];
      },
    },
    controller.signal
  );
  mocks.selectFile.mockResolvedValue(null);
  try {
    await act(async () => root.render(<ImportDialog request={{}} onClose={() => {}} />));
    await click("选择文件或 ZIP");
    const options = mocks.selectFile.mock.calls[0][0];
    expect(
      options.filters.some((filter: { extensions: string[] }) =>
        filter.extensions.includes("privatefile")
      )
    ).toBe(true);
  } finally {
    await act(async () => controller.abort());
  }
});

it("保留未跳过条目的来源提醒，并在导入前可查看", async () => {
  const plan = makePlan();
  plan.diagnostics = [
    {
      sourceId: "source-package",
      code: "source-notice",
      severity: "warning",
      message: "Original source notice",
    },
  ];
  mocks.scanImport.mockResolvedValue(plan);
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={vi.fn()} />)
  );
  await click("有提醒");
  expect(document.body.textContent).toContain("Original source notice");
  expect(button("导入 2 篇")?.disabled).toBe(false);
});

it("确认更换格式后才关闭原计划并重新选择文档", async () => {
  const first = makePlan();
  const closeSource = vi.fn(async () => undefined);
  first.source.close = closeSource;
  mocks.scanImport
    .mockResolvedValueOnce(first)
    .mockImplementation(async (_source, _progress, _signal, dialect) => ({
      ...makePlan(),
      dialect,
    }));
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={vi.fn()} />)
  );
  await act(async () => checkbox("随笔")?.click());
  const format = document.querySelector<HTMLButtonElement>('button[aria-label^="更改格式"]');
  if (!format) throw new Error("Missing format picker");
  await act(async () => format.click());
  const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(item =>
    item.textContent?.includes("Obsidian")
  );
  if (!choice) throw new Error("Missing candidate");
  await act(async () => choice.click());
  expect(checkbox("随笔")?.checked).toBe(false);
  expect(closeSource).not.toHaveBeenCalled();
  await click("更换格式");
  expect(closeSource).toHaveBeenCalledOnce();
  expect(checkbox("随笔")?.checked).toBe(true);
  expect(button("导入 2 篇")?.disabled).toBe(false);
});

it("纯表格来源可用键盘进入第一张表并取消选择", async () => {
  const plan = makePlan();
  plan.docs = [];
  plan.tree = [];
  plan.tables = [
    { path: "data.csv", title: "OnlyTable", headers: ["name"], rowCount: 1, pageCount: 1 },
  ];
  mocks.scanImport.mockResolvedValue(plan);
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/data.csv" }} onClose={vi.fn()} />)
  );
  const item = document.querySelector<HTMLElement>('[role="treeitem"]');
  if (!item) throw new Error("Missing table row");
  expect(item.tabIndex).toBe(0);
  await act(async () => {
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  });
  const actions = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(item =>
    item.textContent?.startsWith("导入 ")
  );
  expect(actions.every(item => item.disabled)).toBe(true);
  expect(checkbox("OnlyTable")?.checked).toBe(false);
});

it("关闭检查窗口后才完成的扫描会释放晚到计划", async () => {
  let finish: (plan: ImportPlan) => void = () => {
    throw new Error("Scan not started");
  };
  mocks.scanImport.mockImplementation(
    () =>
      new Promise<ImportPlan>(resolve => {
        finish = resolve;
      })
  );
  const plan = makePlan();
  const closeSource = vi.fn(async () => undefined);
  plan.source.close = closeSource;
  await act(async () =>
    root.render(<ImportDialog request={{ sourcePath: "/notes/vault" }} onClose={vi.fn()} />)
  );
  await act(async () => root.render(null));
  await act(async () => finish(plan));
  expect(closeSource).toHaveBeenCalledOnce();
});

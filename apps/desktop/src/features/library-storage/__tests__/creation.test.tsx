import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryLocation, LibraryCatalogSnapshot } from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { CreateLibraryForm } from "../CreateLibraryForm";
import { LibraryGate } from "../LibraryGate";

const transport = vi.hoisted(() => ({
  read: vi.fn(),
  create: vi.fn(),
  open: vi.fn(),
  select: vi.fn(),
}));
vi.mock("@/commands/library-storage", () => ({
  readLibraryCatalog: transport.read,
  readLibraryMoves: async () => ({ blocking: false, operations: [] }),
  createLibrary: transport.create,
  openLibraryDirectory: transport.open,
}));
vi.mock("@/commands/file", () => ({ selectFile: transport.select }));
vi.mock("../i18n", () => ({ useLibraryStorageI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/app/WindowControls", () => ({
  MacTrafficLights: () => null,
  WindowControls: () => null,
}));

let host: HTMLDivElement;
let root: Root;
let query: QueryClient;
const original = useSettingStore.getState();
const location: LibraryLocation = {
  id: "library-id",
  name: "研究.db",
  root: "D:/资料/研究",
  locationId: "location-id",
  sourceId: "source-id",
  layout: "directory",
  historicalRoots: [],
  modelDirectories: {},
};
const catalog = (libraries: LibraryLocation[]): LibraryCatalogSnapshot => ({
  version: 1,
  revision: 1,
  libraries,
  defaultParent: "D:/资料",
});
const button = (text: string) => {
  const match = [...host.querySelectorAll("button")].find(item => item.textContent?.includes(text));
  if (!match) throw new Error("Missing action " + text);
  return match;
};
async function name(value: string) {
  const input = host.querySelector<HTMLInputElement>("#library-name");
  if (!input) throw new Error("Missing library name input");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!set) throw new Error("Missing native input setter");
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  const form = host.querySelector("form");
  if (!form) throw new Error("Missing library creation form");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  transport.read.mockReset();
  transport.create.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useSettingStore.setState({
    inited: true,
    setting: { ...original.setting, database: { active: "", databases: [] } },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  useSettingStore.setState({ inited: original.inited, setting: original.setting });
});

describe("首次建库的真实提交与重试交互", () => {
  it("名称位置提交成功前不激活主界面，创建请求携带用户选择的位置", async () => {
    transport.read.mockResolvedValue(catalog([]));
    let finish!: (value: { location: LibraryLocation; retainedCandidates: string[] }) => void;
    transport.create.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    transport.select.mockResolvedValue(["D:/用户选择"]);
    await act(async () =>
      root.render(
        <QueryClientProvider client={query}>
          <LibraryGate>
            <div data-main="true" />
          </LibraryGate>
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() => expect(host.querySelector("#library-name")).not.toBeNull());
    expect(transport.create).not.toHaveBeenCalled();
    expect(host.querySelector("[data-main]")).toBeNull();
    await name("研究");
    await act(async () => button("location.change").click());
    await submit();
    expect(transport.create.mock.calls[0][0]).toMatchObject({
      name: "研究",
      parent: "D:/用户选择",
    });
    expect(useSettingStore.getState().setting.database.active).toBe("");
    expect(host.querySelector("[data-main]")).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    transport.read.mockResolvedValue(catalog([location]));
    await act(async () => finish({ location, retainedCandidates: [] }));
    await vi.waitFor(() => expect(host.querySelector("[data-main]")).not.toBeNull());
    expect(useSettingStore.getState().setting.database.active).toBe(location.name);
  });

  it("写盘失败后允许重试相同意图，改变名称才更换幂等请求身份", async () => {
    transport.create.mockRejectedValue(new Error("write failed"));
    const created = vi.fn();
    await act(async () =>
      root.render(<CreateLibraryForm defaultParent="D:/资料" onCreated={created} />)
    );
    await name("研究");
    await submit();
    expect(created).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    const first = transport.create.mock.calls[0][0];
    await submit();
    expect(transport.create.mock.calls[1][0]).toEqual(first);
    await name("另一个库");
    await submit();
    expect(transport.create.mock.calls[2][0].id).not.toBe(first.id);
    expect(created).not.toHaveBeenCalled();
  });

  it("已有库暂不可读时保留恢复入口，重试读回登记后打开原库而不创建空库", async () => {
    transport.read.mockRejectedValue(new Error("drive unavailable"));
    await act(async () =>
      root.render(
        <QueryClientProvider client={query}>
          <LibraryGate>
            <div data-main="true" />
          </LibraryGate>
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector("form")).toBeNull();
    expect(transport.create).not.toHaveBeenCalled();
    transport.read.mockResolvedValue(catalog([location]));
    await act(async () => button("action.retry").click());
    await vi.waitFor(() => expect(host.querySelector("[data-main]")).not.toBeNull());
    expect(useSettingStore.getState().setting.database.active).toBe(location.name);
    expect(transport.create).not.toHaveBeenCalled();
  });
});

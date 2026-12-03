import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolCallExecutionState } from "@/types";

const transport = vi.hoisted(() => {
  const invoke = vi.fn();
  window.electron = { platform: "darwin", invoke } as unknown as ElectronAPI;
  return { invoke, open: vi.fn() };
});
vi.mock("@/services/page-navigation", () => ({ openPage: transport.open }));
import QueryDatabaseToolRenderer from "../QueryDatabaseToolRenderer";
import DataTableOperationRenderer from "../DataTableOperationRenderer";
import DataTableOpenButton from "../DataTableOpenButton";
import { desktopLocaleSource } from "@/app/i18n/runtime";
import { rememberDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";

let root: Root;
let host: HTMLDivElement;
const originalLocale = desktopLocaleSource.getSnapshot();
const previousSetting = useSettingStore.getState().setting;
const execution = (output?: object): ToolCallExecutionState => ({
  toolCallId: "call",
  toolName: "run_query_database",
  status: output ? "success" : "executing",
  input: "{}",
  output: output ? JSON.stringify(output) : undefined,
  timestamp: 1,
});
const props = { isDark: false, renderDefault: () => null, parsedInput: {} };
const render = async (node: ReactNode) => {
  await act(async () => root.render(node));
};
const button = () => {
  const element = host.querySelector("button");
  if (!element) throw new Error("缺少交互按钮");
  return element;
};

beforeEach(() => {
  transport.invoke.mockReset();
  transport.open.mockReset();
  desktopLocaleSource.setLocale("zh-CN");
  useSettingStore.setState({
    setting: { ...previousSetting, database: { ...previousSetting.database, active: "review.db" } },
  });
  rememberDatabaseConnection({ databaseName: "review.db", connectionId: "connection" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  desktopLocaleSource.setLocale(originalLocale);
  useSettingStore.setState({ setting: previousSetting });
});

it("运行中到失败时自动展开，用户收起后重绘仍保持收起", async () => {
  await render(<QueryDatabaseToolRenderer {...props} execution={execution()} />);
  const failed = execution({
    kind: "query-run",
    ok: false,
    code: "bad code",
    error: "parse failure",
  });
  await render(<QueryDatabaseToolRenderer {...props} execution={failed} />);
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("parse failure");
  await act(async () => button().click());
  await render(<QueryDatabaseToolRenderer {...props} execution={{ ...failed }} />);
  expect(button().getAttribute("aria-expanded")).toBe("false");
});

it("创建失败到达后源码预览也默认展开", async () => {
  await render(<QueryDatabaseToolRenderer {...props} execution={execution()} />);
  await render(
    <QueryDatabaseToolRenderer
      {...props}
      execution={execution({ kind: "query-create", ok: false, code: "bad code", error: "invalid" })}
    />
  );
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("pre")?.textContent).toBe("bad code");
});

it("同名查询列按唯一 key 渲染各自的预览值", async () => {
  await render(
    <QueryDatabaseToolRenderer
      {...props}
      execution={execution({
        kind: "query-run",
        ok: true,
        columns: [
          { key: "a", title: "同名", type: "number" },
          { key: "b", title: "同名", type: "number" },
        ],
        previewRows: [{ a: "1", b: "2" }],
      })}
    />
  );
  expect(button().getAttribute("aria-expanded")).toBe("false");
  await act(async () => button().click());
  expect([...host.querySelectorAll("td")].map(cell => cell.textContent)).toEqual(["1", "2"]);
});

it("两个结果视图随语言切换刷新描述，保留业务标题", async () => {
  await render(
    <>
      <QueryDatabaseToolRenderer
        {...props}
        execution={execution({ kind: "query-run", ok: true, title: "用户标题" })}
      />
      <DataTableOperationRenderer
        {...props}
        execution={execution({ kind: "table-create", ok: true, title: "用户标题" })}
      />
    </>
  );
  const original = host.textContent;
  await act(async () => desktopLocaleSource.setLocale("en-US"));
  const english = host.textContent;
  expect(english).not.toBe(original);
  expect(english).toContain("用户标题");
  await act(async () => desktopLocaleSource.setLocale("zh-TW"));
  expect(host.textContent).not.toBe(original);
  expect(host.textContent).not.toBe(english);
});

it("跨库结果和已删除目标都不能导航", async () => {
  await render(<DataTableOpenButton databaseName="other.db" itemId={22} tableId={1} />);
  await act(async () => button().click());
  expect(transport.invoke).not.toHaveBeenCalled();
  expect(transport.open).not.toHaveBeenCalled();
  await render(<DataTableOpenButton databaseName="review.db" itemId={22} tableId={1} />);
  transport.invoke.mockResolvedValue(null);
  await act(async () => button().click());
  expect(transport.open).not.toHaveBeenCalled();
  expect(button().disabled).toBe(false);
});

it("读取期间切库会废弃跳转，重新点击有效结果才打开匹配表", async () => {
  let complete: (value: { id: number; dataTableId: number }) => void = () => {
    throw new Error("读取尚未开始");
  };
  transport.invoke.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        complete = resolve;
      })
  );
  await render(<DataTableOpenButton databaseName="review.db" itemId={22} tableId={1} />);
  await act(async () => button().click());
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "other.db" } },
  }));
  await act(async () => complete({ id: 22, dataTableId: 1 }));
  expect(transport.open).not.toHaveBeenCalled();
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: "review.db" } },
  }));
  transport.invoke.mockResolvedValue({ id: 22, dataTableId: 1 });
  await act(async () => button().click());
  expect(transport.open).toHaveBeenCalledWith("database-detail", { id: 22 });
});

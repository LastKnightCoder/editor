import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Pdf } from "@/types";
import type { PdfReader } from "../reader/PdfReader";

const boundary = vi.hoisted(() => ({
  read: vi.fn(),
  record: vi.fn(),
  reader: null as Parameters<typeof PdfReader>[0] | null,
}));
vi.mock("@/commands", async original => ({
  ...(await original<typeof import("@/commands")>()),
  getPdfById: boundary.read,
  recordPdfPage: boundary.record,
}));
vi.mock("../queries", async original => ({
  ...(await original<typeof import("../queries")>()),
  useDatabaseReady: () => ({ database: "last-page.db", ready: true }),
}));
vi.mock("../reader/PdfReader", () => ({
  PdfReader: (props: Parameters<typeof PdfReader>[0]) => {
    boundary.reader = props;
    return null;
  },
}));

import { lastPageKey, syncLastPage, usePdfLastPage } from "../lastPage";
import { WhiteboardPdfReader } from "../reader/WhiteboardPdfReader";
import { detailKey } from "../queries";
import { invokingCommandScope, rememberDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import { useReadingPositions } from "../reader/readingPosition";

const context = {
  databaseName: "last-page.db",
  connectionId: "last-page-original",
  directory: "/library",
  home: "/home",
  locationId: "last-page-location",
};
const replacement = "last-page-replacement";
const pdf = { id: 42, lastPage: 6, pageCount: 20 } as Pdf;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let value: ReturnType<typeof usePdfLastPage>;
let previousSetting: ReturnType<typeof useSettingStore.getState>["setting"];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
function PageProbe() {
  value = usePdfLastPage(pdf);
  return null;
}
function currentReader() {
  return boundary.reader;
}
async function render(whiteboard = false) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <PageProbe />
        {whiteboard && <WhiteboardPdfReader pdf={pdf} />}
      </QueryClientProvider>
    )
  );
  await settle();
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  previousSetting = useSettingStore.getState().setting;
  useSettingStore.setState({
    setting: {
      ...previousSetting,
      database: { ...previousSetting.database, active: context.databaseName },
    },
  });
  rememberDatabaseConnection(context);
  boundary.reader = null;
  boundary.read.mockResolvedValue(pdf);
  boundary.record.mockResolvedValue("reading");
  useReadingPositions.setState({ positions: {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  useSettingStore.setState({ setting: previousSetting });
  vi.useRealTimers();
});

it("同名库重连不采用旧页码缓存或旧 PDF 属性，白板等新查询完成再初始化", async () => {
  client.setQueryData(lastPageKey(context.databaseName, pdf.id, context.connectionId), 6);
  await render(true);
  expect(boundary.reader?.initialPosition?.page).toBe(6);
  const obsolete = boundary.reader?.onPositionChange;
  const fresh = deferred<Pdf>();
  boundary.read.mockReturnValue(fresh.promise);
  boundary.reader = null;
  await act(async () => rememberDatabaseConnection({ ...context, connectionId: replacement }));
  expect(value.ready).toBe(false);
  expect(boundary.reader).toBeNull();
  await act(async () => fresh.resolve({ ...pdf, lastPage: 1 }));
  await settle();
  expect(value.page).toBe(1);
  expect(currentReader()?.initialPosition?.page).toBe(1);
  await act(async () => {
    obsolete?.({ page: 9, y: 20 });
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(boundary.record).not.toHaveBeenCalled();
  expect(client.getQueryData(lastPageKey(context.databaseName, pdf.id, replacement))).toBe(1);
});

it("旧连接迟到的读取与保存回调都不能污染替换连接的页码和详情", async () => {
  const old = deferred<Pdf>();
  const scopes: unknown[] = [];
  boundary.read.mockImplementation(() => {
    scopes.push(invokingCommandScope());
    return scopes.length === 1 ? old.promise : Promise.resolve({ ...pdf, lastPage: 1 });
  });
  await render();
  expect(value.ready).toBe(false);
  await act(async () => rememberDatabaseConnection({ ...context, connectionId: replacement }));
  await settle();
  expect(value.page).toBe(1);
  client.setQueryData(detailKey(context.databaseName, pdf.id), { ...pdf, lastPage: 1 });
  await act(async () => {
    old.resolve({ ...pdf, lastPage: 9 });
    syncLastPage(client, context.databaseName, pdf.id, 6, context.connectionId);
  });
  await settle();
  expect(value.page).toBe(1);
  expect(client.getQueryData(lastPageKey(context.databaseName, pdf.id, replacement))).toBe(1);
  expect(client.getQueryData(detailKey(context.databaseName, pdf.id))).toMatchObject({
    lastPage: 1,
  });
  expect(scopes).toEqual([
    expect.objectContaining({
      databaseName: context.databaseName,
      connectionId: context.connectionId,
    }),
    expect.objectContaining({ databaseName: context.databaseName, connectionId: replacement }),
  ]);
});

it("正常连接下白板从共享页码恢复，翻页成功后同步缓存且不重置当前阅读位置", async () => {
  const scopes: unknown[] = [];
  boundary.record.mockImplementation(async () => {
    scopes.push(invokingCommandScope());
    return "reading";
  });
  await render(true);
  expect(boundary.reader?.initialPosition).toMatchObject({ page: 6, y: 0 });
  await act(async () => {
    boundary.reader?.onPositionChange?.({ page: 8, y: 40 });
    await vi.advanceTimersByTimeAsync(500);
  });
  await settle();
  expect(value.page).toBe(8);
  expect(boundary.reader?.initialPosition?.page).toBe(6);
  expect(scopes).toEqual([expect.objectContaining({ connectionId: context.connectionId })]);
  expect(useReadingPositions.getState().positions[pdf.id]).toMatchObject({ page: 8, y: 40 });
});

it("页码查询失败仍可打开白板原件，不把旧 PDF 行的页码当作新连接的进度", async () => {
  boundary.read.mockRejectedValue(new Error("page unavailable"));
  await render(true);
  expect(value.ready).toBe(true);
  expect(boundary.reader?.initialPosition?.page).toBe(1);
});

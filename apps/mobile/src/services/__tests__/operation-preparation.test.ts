import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { LocalOperationPreparation } from "../operation-preparation";
import { setActiveDatabase, databaseReplacementState } from "../database-runtime";
import { settleLibraryRequests } from "../ipc-requests";
import type { OperationPreparationProgress } from "@tau/db-schema/operation-subject";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../utils/perf", () => ({ logPerf: vi.fn() }));
vi.mock("../../features/calendar/cache", () => ({ invalidateCalendarAfterMutation: vi.fn() }));

const context = (database = "library") => ({
  database,
  generation: "generation",
  version: databaseReplacementState(database).version,
});
const page = (afterId: string, hasMore: boolean): OperationPreparationProgress => ({
  phase: "prepared",
  afterId,
  hasMore,
  prepared: 1,
  recovered: 0,
});
afterEach(async () => {
  setActiveDatabase("");
  await settleLibraryRequests();
  vi.resetAllMocks();
});

it("后台分页原样保留 i64 游标，错误不消费当前页，末页后重新查持久队列", async () => {
  setActiveDatabase("library");
  const requests: unknown[] = [],
    answers = [
      page("9223372036854775800", true),
      new Error("native failure"),
      page("9223372036854775801", false),
      page("-8", false),
    ];
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    requests.push(args);
    const result = answers.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  const worker = new LocalOperationPreparation();
  await worker.flush(context());
  await expect(worker.flush(context())).rejects.toThrow("native failure");
  await worker.flush(context());
  await worker.flush(context());
  expect(requests).toEqual(
    [null, "9223372036854775800", "9223372036854775800", null].map(afterId => ({
      payload: {
        expectedDatabaseName: "library",
        expectedGeneration: "generation",
        afterId,
        limit: 128,
      },
    }))
  );
});

it("换库不复用旧在途结果，迟到响应不推进新库或原库游标", async () => {
  setActiveDatabase("library");
  let resolve: (value: unknown) => void = () => {
    throw new Error("请求尚未创建");
  };
  const requests: unknown[] = [];
  vi.mocked(invoke).mockImplementation((_command, args) => {
    requests.push(args);
    return new Promise(done => {
      resolve = done;
    });
  });
  const worker = new LocalOperationPreparation(),
    old = context(),
    first = worker.flush(old);
  expect(worker.flush(old)).toBe(first);
  setActiveDatabase("other");
  expect(() => worker.flush(context("other"))).toThrow("DATABASE_REPLACED");
  const failed = expect(first).rejects.toThrow("DATABASE_REPLACED");
  resolve(page("100", true));
  await failed;
  setActiveDatabase("library");
  vi.mocked(invoke).mockResolvedValue(page("-8", false));
  await worker.flush(old);
  expect(vi.mocked(invoke).mock.calls.at(-1)?.[1]).toEqual({
    payload: {
      expectedDatabaseName: "library",
      expectedGeneration: "generation",
      afterId: null,
      limit: 128,
    },
  });
  expect(requests).toHaveLength(1);
});

it("前台作用域暂停及停止不会确认迟到页，后台写入仍进入资料库替换等待", async () => {
  setActiveDatabase("library");
  let finish: (value: unknown) => void = () => {
    throw new Error("请求尚未创建");
  };
  vi.mocked(invoke).mockImplementation(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  const worker = new LocalOperationPreparation(),
    task = worker.flush(context());
  let drained = false;
  const drain = settleLibraryRequests().then(() => {
    drained = true;
  });
  await Promise.resolve();
  expect(drained).toBe(false);
  worker.stop();
  const rejected = expect(task).rejects.toThrow("DATABASE_REPLACED");
  finish(page("-8", true));
  await rejected;
  await drain;
  expect(drained).toBe(true);
  expect(() => worker.flush(context())).toThrow("DATABASE_REPLACED");
});

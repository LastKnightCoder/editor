import type { BatchDeleteExecutionResult } from "../../../../../shared/batch-deletion";
import { Activity, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BatchDeleteDialog } from "../BatchControls";
import { listTranslator } from "../i18n";
import { definePage } from "@/page/definePage";
import { PageProvider, usePage, type Navigator } from "@/page/PageProvider";

definePage({ key: "delete-test-source", label: "源文档", params: {}, component: () => null });
definePage({ key: "delete-test-fallback", label: "回退文档", params: {}, component: () => null });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function button(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    element => element.textContent?.trim() === label
  );
  if (!found) throw new Error(`Missing action: ${label}`);
  return found;
}

const render = async (element: React.ReactNode) => {
  await act(async () => root.render(element));
  await act(async () => vi.advanceTimersByTimeAsync(20));
};

// 回归：逐项删除更新列表缓存时，数量变化曾把正在执行的弹窗重置成可确认状态。
it("列表数量变化期间保持执行锁，不能取消或重复提交", async () => {
  const pending = Promise.withResolvers<BatchDeleteExecutionResult>();
  const onExecute = vi.fn(() => pending.promise);
  const onOpenChange = vi.fn();
  const view = (count: number) => (
    <BatchDeleteDialog
      open
      onOpenChange={onOpenChange}
      title="删除测试条目"
      previewTitles={[]}
      totalCount={count}
      loadImpact={async () => ({ dangerPoints: [] })}
      onExecute={onExecute}
    />
  );
  await render(view(3));
  await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
  await render(view(2));
  expect(button(listTranslator.t("batch.cancel")).disabled).toBe(true);
  expect(button(listTranslator.t("batch.confirmDelete")).disabled).toBe(true);
  expect(onOpenChange).not.toHaveBeenCalled();
  pending.resolve({ succeededCount: 3, failed: [] });
  await act(async () => pending.promise);
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

it("父视图保留失败勾选后仍能只重试失败项，并累计成功数量", async () => {
  const attempts: Array<readonly (string | number)[] | undefined> = [];
  const completed = vi.fn();
  function Parent() {
    const [count, setCount] = useState(2);
    return (
      <BatchDeleteDialog
        open
        onOpenChange={() => undefined}
        title="删除测试条目"
        previewTitles={[]}
        totalCount={count}
        loadImpact={async () => ({ dangerPoints: [] })}
        onExecute={async (_progress, retryIds) => {
          attempts.push(retryIds);
          if (attempts.length === 1) {
            setCount(1);
            return { succeededCount: 1, failed: [{ id: 2, title: "B", reason: "暂不可用" }] };
          }
          return { succeededCount: 1, failed: [] };
        }}
        onCompleted={completed}
      />
    );
  }
  await render(<Parent />);
  await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
  await act(async () => button(listTranslator.t("batch.retryFailed", { count: 1 })).click());
  expect(attempts).toEqual([undefined, [2]]);
  expect(completed).toHaveBeenCalledExactlyOnceWith(2);
});

it("预检明确阻断时不能执行删除", async () => {
  const execute = vi.fn(async () => ({ succeededCount: 1, failed: [] }));
  const view = (loadImpact: () => Promise<{ dangerPoints: string[]; blockingReason?: string }>) => (
    <BatchDeleteDialog
      open
      onOpenChange={() => undefined}
      title="删除测试条目"
      totalCount={1}
      previewTitles={[]}
      loadImpact={loadImpact}
      onExecute={execute}
    />
  );
  await render(view(async () => ({ dangerPoints: [], blockingReason: "正在协作" })));
  await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
  expect(execute).not.toHaveBeenCalled();
  expect(button(listTranslator.t("batch.confirmDelete")).disabled).toBe(true);
});

it("影响检查失败后禁止确认，重试检查成功才允许执行", async () => {
  let available = false;
  const execute = vi.fn(async () => ({ succeededCount: 1, failed: [] }));
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await render(
      <BatchDeleteDialog
        open
        onOpenChange={() => undefined}
        title="删除测试条目"
        totalCount={1}
        previewTitles={[]}
        onExecute={execute}
        loadImpact={async () => {
          if (!available) throw new Error("读取暂不可用");
          return { dangerPoints: [] };
        }}
      />
    );
    expect(button(listTranslator.t("batch.confirmDelete")).disabled).toBe(true);
    available = true;
    await act(async () => button(listTranslator.t("batch.retry")).click());
    await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
    expect(execute).toHaveBeenCalledOnce();
  } finally {
    log.mockRestore();
  }
});

it("Activity 停驻后恢复仍保留部分失败结果，不重新检查已成功删除的目标", async () => {
  const check = vi.fn(async () => ({ dangerPoints: [] }));
  const execute = vi.fn(async () => ({
    succeededCount: 1,
    failed: [{ id: 2, title: "B", reason: "暂不可用" }],
  }));
  const view = (visible: boolean) => (
    <Activity mode={visible ? "visible" : "hidden"}>
      <BatchDeleteDialog
        open
        onOpenChange={() => undefined}
        title="删除测试条目"
        previewTitles={[]}
        totalCount={2}
        loadImpact={check}
        onExecute={execute}
      />
    </Activity>
  );
  await render(view(true));
  await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
  await render(view(false));
  await render(view(true));
  expect(button(listTranslator.t("batch.retryFailed", { count: 1 })).disabled).toBe(false);
  expect(check).toHaveBeenCalledOnce();
});

it("执行中阻止离页，部分结果返回后允许回退到仍存在的文档", async () => {
  const pending = Promise.withResolvers<BatchDeleteExecutionResult>();
  let navigator: Navigator | undefined;
  function Parent() {
    navigator = usePage().navigator;
    return (
      <BatchDeleteDialog
        open
        onOpenChange={() => undefined}
        title="删除测试条目"
        totalCount={2}
        previewTitles={[]}
        loadImpact={async () => ({ dangerPoints: [] })}
        onExecute={() => pending.promise}
        onExecuted={() => navigator?.push("delete-test-fallback")}
      />
    );
  }
  await render(
    <PageProvider initialKey="delete-test-source">
      <Parent />
    </PageProvider>
  );
  await act(async () => button(listTranslator.t("batch.confirmDelete")).click());
  await act(async () => navigator?.push("delete-test-fallback"));
  expect(navigator?.current()?.key).toBe("delete-test-source");
  pending.resolve({ succeededCount: 1, failed: [{ id: 2, title: "B", reason: "暂不可用" }] });
  await act(async () => pending.promise);
  expect(navigator?.current()?.key).toBe("delete-test-fallback");
});

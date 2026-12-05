import { describe, expect, it, vi } from "vitest";
import { abortSignalAny, installAbortSignalAnyPolyfill } from "../abort-signal-any-polyfill";

// 回归背景：GitHub Issue #16，Huawei WebView 114（Chromium 114）缺少原生 AbortSignal.any
describe("abortSignalAny", () => {
  it("空集合返回未取消的新信号", () => {
    const signal = abortSignalAny([]);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it("存在已取消源信号时立即返回已取消信号并保留首个原因，且不给后续源挂监听", () => {
    const first = new AbortController();
    const second = new AbortController();
    const pending = new AbortController();
    const addSpy = vi.spyOn(pending.signal, "addEventListener");

    const firstReason = new Error("first-abort");
    first.abort(firstReason);
    second.abort(new Error("second-abort"));

    const combined = abortSignalAny([first.signal, second.signal, pending.signal]);

    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe(firstReason);
    expect(addSpy).not.toHaveBeenCalled();
  });

  it("任意源信号取消时同步取消组合信号并立即清理其余源信号的监听", () => {
    const longLived = new AbortController();
    const request = new AbortController();
    const removeSpy = vi.spyOn(longLived.signal, "removeEventListener");
    const onAbort = vi.fn();

    const combined = abortSignalAny(new Set([longLived.signal, request.signal]));
    combined.addEventListener("abort", onAbort);

    const reason = new Error("request-cancelled");
    request.abort(reason);

    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe(reason);
    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));

    // 后续长生命周期信号取消不应再次触发组合信号事件或改写原因
    longLived.abort(new Error("later"));
    expect(combined.reason).toBe(reason);
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it("重复传入同一源信号只注册一次监听", () => {
    const source = new AbortController();
    const addSpy = vi.spyOn(source.signal, "addEventListener");

    const combined = abortSignalAny([source.signal, source.signal]);
    expect(addSpy).toHaveBeenCalledTimes(1);

    source.abort("dup");
    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe("dup");
  });

  it("包含非 AbortSignal 元素时抛出 TypeError", () => {
    expect(() => abortSignalAny(["not-a-signal" as unknown as AbortSignal])).toThrow(TypeError);
  });

  it("仅在缺失 AbortSignal.any 时安装，不覆盖已有实现", () => {
    const existing = vi.fn();
    const withNative = { any: existing } as unknown as typeof AbortSignal;
    expect(installAbortSignalAnyPolyfill(withNative)).toBe(false);
    expect(withNative.any).toBe(existing);

    const withoutNative = {} as unknown as typeof AbortSignal;
    expect(installAbortSignalAnyPolyfill(withoutNative)).toBe(true);
    expect(withoutNative.any).toBe(abortSignalAny);
  });
});

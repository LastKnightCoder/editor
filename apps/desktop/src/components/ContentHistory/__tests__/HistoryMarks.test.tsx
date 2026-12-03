import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MarkRenderProps } from "@tau/editor";
import { expect, it } from "vitest";
import { composeEditorMarks } from "../HistoryMarks";

it("宿主更新正文快照时保留组合标注内的交互状态", async () => {
  // 两层标注同时开启时，正文快照更新曾重挂全部叶子，丢失叶子内的交互状态。
  function Outer({ children }: MarkRenderProps) {
    return <span>{children}</span>;
  }
  function Inner({ children }: MarkRenderProps) {
    const [pressed, setPressed] = useState(false);
    return (
      <button aria-pressed={pressed} onClick={() => setPressed(value => !value)}>
        {children}
      </button>
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = async () => {
    const { leafWrapper: Leaf } = composeEditorMarks(
      { leafWrapper: Outer },
      { leafWrapper: Inner }
    );
    if (!Leaf) throw new Error("组合标注未生成");
    await act(async () =>
      root.render(<Leaf leaf={{ type: "formatted", text: "正文" }}>正文</Leaf>)
    );
  };
  try {
    await render();
    const button = host.querySelector("button");
    if (!button) throw new Error("标注交互未挂载");
    await act(async () => button.click());
    expect(button.getAttribute("aria-pressed")).toBe("true");
    await render();
    expect(host.querySelector("button")?.getAttribute("aria-pressed")).toBe("true");
  } finally {
    await act(async () => root.unmount());
  }
});

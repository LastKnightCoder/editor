import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Menu } from "@tau/ui";
import { TreeRow } from "../TreeRow";

it("名片预览跟随行焦点且不吞掉 Enter、点击和右键菜单动作", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const action = vi.fn();
  try {
    await act(async () =>
      root.render(
        <TreeRow
          icon={<span />}
          title="Lecture"
          tooltip={<span>Distributed systems</span>}
          onClick={open}
          menu={<Menu.Item onSelect={action}>Inspect resource</Menu.Item>}
        />
      )
    );
    const row = host.querySelector<HTMLElement>("[role=button]");
    if (!row) throw new Error("资料行未挂载");
    await act(async () => row.focus());
    const tooltipId = row.getAttribute("aria-describedby");
    expect(tooltipId).not.toBeNull();
    const tooltip = tooltipId ? document.getElementById(tooltipId) : null;
    expect(tooltip?.hasAttribute("inert")).toBe(false);
    expect(tooltip?.textContent).toContain("Distributed systems");
    await act(async () =>
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
    );
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => row.click());
    expect(open).toHaveBeenCalledTimes(2);
    await act(async () =>
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))
    );
    const menuItem = document.querySelector<HTMLElement>('[role="menuitem"]');
    if (!menuItem) throw new Error("右键菜单未打开");
    await act(async () => menuItem.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, expect, it, vi } from "vitest";
import KanbanCard from "../KanbanCard";
import PluginManager from "../../../PluginManager";
import { builtInPlugins } from "../../../plugins";
import type { CellPlugin, ColumnDef } from "../../../types";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  vi.useRealTimers();
});

async function mount() {
  const pluginManager = new PluginManager();
  pluginManager.registerPlugins(builtInPlugins as CellPlugin<unknown>[]);
  const columns: ColumnDef[] = [{ id: "title", title: "标题", type: "text", isPrimary: true }];
  const row = { id: "r", title: "任务" };
  const onHover = vi.fn();
  const onClick = vi.fn();
  const onToggleDone = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = async (count: number, visible = true) =>
    act(async () => {
      root?.render(
        <DndProvider backend={HTML5Backend}>
          <Activity mode={visible ? "visible" : "hidden"}>
            <KanbanCard
              row={row}
              columns={columns}
              pluginManager={pluginManager}
              theme="light"
              visibleFieldIds={[]}
              showFieldLabels={false}
              index={0}
              groupValue="a"
              multiMembership={{ totalCount: count, otherGroups: [] }}
              onHoverRowChange={onHover}
              onClick={onClick}
              onToggleDone={onToggleDone}
            />
          </Activity>
        </DndProvider>
      );
    });
  await render(2);
  const card = host.firstElementChild;
  if (!card) throw new Error("卡片未挂载");
  const mouse = async (type: string) =>
    act(async () => {
      card.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
    });
  return { render, mouse, onHover };
}

it("分身变为单归属以及卸载时均释放该实例的悬停", async () => {
  const { render, mouse, onHover } = await mount();
  await mouse("mouseover");
  const target = onHover.mock.calls[0]?.[0];
  expect(target).toMatchObject({ rowId: "r" });
  expect(onHover).toHaveBeenLastCalledWith(target, true);
  await render(1);
  expect(onHover).toHaveBeenLastCalledWith(target, false);
  await mouse("mouseout");
  await render(2);
  expect(onHover).toHaveBeenLastCalledWith(target, false);
  await mouse("mouseover");
  expect(onHover).toHaveBeenLastCalledWith(target, true);
  await act(async () => root?.unmount());
  root = undefined;
  expect(onHover).toHaveBeenLastCalledWith(target, false);
});

it("Activity 恢复后首次进入卡片即重新声明悬停所有权", async () => {
  const { render, mouse, onHover } = await mount();
  await mouse("mouseover");
  const target = onHover.mock.calls[0]?.[0];
  expect(target).toMatchObject({ rowId: "r" });
  await render(2, false);
  expect(onHover).toHaveBeenLastCalledWith(target, false);
  await render(2);
  onHover.mockClear();
  await mouse("mouseover");
  expect(onHover).toHaveBeenLastCalledWith(target, true);
  await mouse("mouseout");
  expect(onHover).toHaveBeenLastCalledWith(target, false);
});

it("开始拖动释放悬停，拖动结束不会恢复陈旧悬停", async () => {
  vi.useFakeTimers();
  const { mouse, onHover } = await mount();
  await mouse("mouseover");
  const target = onHover.mock.calls[0]?.[0];
  expect(onHover).toHaveBeenLastCalledWith(target, true);
  await mouse("dragstart");
  await act(async () => vi.runOnlyPendingTimers());
  expect(onHover).toHaveBeenLastCalledWith(target, false);
  await mouse("dragend");
  expect(onHover).toHaveBeenLastCalledWith(target, false);
});

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { assert, expect, it, vi } from "vitest";
import Database, { type DatabaseRef } from "../../../Database";
import type { ColumnDef, TableViewConfig } from "../../../types";

it("拖动历史任务失焦时取消，完成移动后一次撤销恢复两列", async () => {
  const ref = createRef<DatabaseRef>();
  const save = vi.fn();
  const open = vi.fn();
  const cell = (day: number) => {
    const ms = new Date(2001, 0, day, 9).getTime();
    return { start: ms, end: ms };
  };
  const row = { id: "r", a: cell(2), b: cell(4) };
  const columns: ColumnDef[] = [
    { id: "a", type: "date", title: "开始" },
    { id: "b", type: "date", title: "结束" },
  ];
  const config: TableViewConfig = {
    columnOrder: ["a", "b"],
    rowOrder: ["r"],
    sorts: [],
    filters: null,
    viewOptions: { timeline: { startDateColumnId: "a", endDateColumnId: "b" } },
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const mouse = (target: EventTarget, type: string, clientX: number) =>
    act(() => {
      target.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true, cancelable: true }));
    });
  try {
    await act(async () =>
      root.render(
        <DndProvider backend={HTML5Backend}>
          <Database
            ref={ref}
            data={[row]}
            columns={columns}
            activeViewId={1}
            views={[{ id: 1, name: "项目", type: "timeline", config, order: 0 }]}
            viewConfig={config}
            onDataChange={save}
            onRowDetailOpen={open}
          />
        </DndProvider>
      )
    );
    const bar = host.querySelector<HTMLElement>('[data-timeline-bar="r"]');
    assert(bar);
    const api = ref.current;
    assert(api);
    mouse(bar, "mousedown", 0);
    mouse(document, "mousemove", 120);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    mouse(document, "mouseup", 120);
    expect(api.getRows()).toEqual([row]);
    expect(save).not.toHaveBeenCalled();

    mouse(bar, "mousedown", 0);
    mouse(document, "mousemove", 120);
    mouse(document, "mouseup", 120);
    mouse(bar, "click", 120);
    expect(open).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    const [moved] = api.getRows();
    expect(moved.a).not.toEqual(row.a);
    expect(moved.b).not.toEqual(row.b);
    const owner = host.querySelector<HTMLElement>('[tabindex="-1"]');
    assert(owner);
    act(() => {
      owner.focus();
      owner.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(api.getRows()).toEqual([row]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

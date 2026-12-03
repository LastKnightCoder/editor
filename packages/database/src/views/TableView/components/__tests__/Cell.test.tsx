import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Cell from "../Cell";
import { CellPlugin, CellValue, ColumnDef } from "../../../../types";

// 模拟日期选择器「确定」：同一事件里先回调新值、再结束编辑
const plugin: CellPlugin<unknown> = {
  type: "fake",
  name: "fake",
  editable: true,
  Renderer: ({ value }) => <span data-testid="renderer">{String(value)}</span>,
  Editor: ({ value, onCellValueChange, onFinishEdit }) => (
    <div>
      <span data-testid="editor-value">{String(value)}</span>
      <button data-testid="commit" onClick={() => (onCellValueChange("next"), onFinishEdit())} />
      <button data-testid="clear" onClick={() => (onCellValueChange(""), onFinishEdit())} />
      <button data-testid="draft" onClick={() => onCellValueChange("draft")} />
    </div>
  ),
};

describe("表格单元格编辑", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onValueChange = vi.fn();
  const onStopEditing = vi.fn();

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    onValueChange.mockReset();
    onStopEditing.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (value: CellValue, isEditing: boolean, column: Partial<ColumnDef> = {}) =>
    act(() =>
      root.render(
        <Cell
          rowId="r1"
          columnId="c1"
          column={{ id: "c1", title: "列", type: "fake", ...column }}
          value={value}
          width={120}
          isSelected
          isEditing={isEditing}
          theme="light"
          readonly={false}
          plugin={plugin}
          onSelect={vi.fn()}
          onDoubleClick={vi.fn()}
          onStartEditing={vi.fn()}
          onStopEditing={onStopEditing}
          onValueChange={onValueChange}
          onColumnChange={vi.fn()}
        />
      )
    );
  const click = (id: string) =>
    act(() => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click());

  it("同一事件内改值并结束编辑，保存的是新值", () => {
    render("prev", true);
    click("commit");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("r1", "c1", "next");
    expect(onStopEditing).toHaveBeenCalledOnce();
  });

  it("按最新草稿校验：必填列清空后结束编辑不保存", () => {
    render("prev", true, { validation: { required: true } });
    click("clear");
    expect(onValueChange).not.toHaveBeenCalled();
    expect(onStopEditing).toHaveBeenCalledOnce();
  });

  it("重新进入编辑以当前值重置草稿，不带出上次残留", () => {
    render("prev", true);
    click("draft");
    render("prev", false);
    render("external", false);
    render("external", true);
    expect(container.querySelector('[data-testid="editor-value"]')!.textContent).toBe("external");
  });

  // 回归：普通左键拖选多格未阻止 mousedown 默认行为时，浏览器原生文字选区会跨虚拟行选中上下行与外部正文
  it("左键按下非编辑态单元格时阻止原生拖选并清空残留文本选区，且仍可二次点击进入编辑", () => {
    const onPointerDown = vi.fn();
    const onStartEditing = vi.fn();
    const outside = document.createElement("p");
    outside.textContent = "表格下方正文";
    document.body.append(outside);
    try {
      const range = document.createRange();
      range.selectNodeContents(outside);
      const selection = window.getSelection();
      expect(selection).not.toBeNull();
      selection?.removeAllRanges();
      selection?.addRange(range);
      expect(selection?.isCollapsed).toBe(false);

      act(() =>
        root.render(
          <Cell
            rowId="r1"
            columnId="c1"
            column={{ id: "c1", title: "列", type: "fake" }}
            value="hello"
            width={120}
            isSelected
            isEditing={false}
            theme="light"
            readonly={false}
            plugin={plugin}
            onSelect={vi.fn()}
            onDoubleClick={vi.fn()}
            onStartEditing={onStartEditing}
            onStopEditing={onStopEditing}
            onValueChange={onValueChange}
            onColumnChange={vi.fn()}
            onPointerDown={onPointerDown}
          />
        )
      );

      const cell = container.querySelector<HTMLElement>('[data-cell="r1:c1"]');
      expect(cell).not.toBeNull();
      const down = new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true });
      act(() => {
        cell?.dispatchEvent(down);
      });

      expect(down.defaultPrevented).toBe(true);
      expect(selection?.rangeCount).toBe(0);
      expect(onPointerDown).toHaveBeenCalledExactlyOnceWith("r1", "c1", false);

      act(() => {
        cell?.click();
      });
      expect(onStartEditing).toHaveBeenCalledExactlyOnceWith("r1", "c1");
    } finally {
      outside.remove();
    }
  });
});

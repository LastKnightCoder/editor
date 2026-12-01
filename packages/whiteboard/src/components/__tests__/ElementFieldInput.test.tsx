import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { WhiteboardModel } from "@tau/collaboration";
import { createServiceRegistry } from "@tau/shared/service-registry";
import Board from "../../Board";
import { BoardContext } from "../../context";
import { WhiteboardContractCatalog } from "../../collaboration/catalog";
import { createWhiteboardBinding } from "../../collaboration/binding";
import {
  defineElement,
  defineWhiteboardExtension,
  hostWhiteboardExtensions,
} from "../../extensions/authorApi";
import type { WhiteboardAPI } from "../../extensions/authorTypes";
import { ElementTextField } from "../../extensions/ElementTextField";
import { IElementTextField } from "../../extensions/elementTextFieldService";
import { ElementFieldInput } from "../ElementFieldInput";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function mountInput() {
  const onDone = vi.fn();
  let api!: WhiteboardAPI;
  const extensions = hostWhiteboardExtensions([
    defineWhiteboardExtension({
      id: "example.field",
      elements: [
        defineElement({
          type: "example.field.label",
          dataVersion: 1,
          collaboration: { textFields: ["text"] },
          resources: [],
          render: ({ element }) => (
            <foreignObject width={100} height={40}>
              <ElementTextField elementId={element.id} field="text" autoFocus onDone={onDone} />
            </foreignObject>
          ),
        }),
      ],
      create(value) {
        api = value;
        return {};
      },
    }),
  ]);
  const catalog = await WhiteboardContractCatalog.prepare(
    extensions.map(extension => ({ owner: extension.id, elements: extension.elements ?? [] }))
  );
  const doc = new Y.Doc({ gc: false });
  const model = new WhiteboardModel(doc);
  const page = model.submit([{ type: "create_page", title: "页" }], null).createdIds[0];
  const binding = createWhiteboardBinding(model, { pageId: page, types: {}, catalog });
  const board = new Board(
    [],
    { minX: 0, minY: 0, width: 800, height: 600, zoom: 1 },
    { selectedElements: [], selectArea: null }
  );
  board.attachDocument(binding);
  board.installExtensions(
    extensions,
    undefined,
    createServiceRegistry(register => register(IElementTextField, { Input: ElementFieldInput }))
  );
  const id = api.submit([
    {
      type: "create",
      element: {
        type: "example.field.label",
        data: { text: "已保存" },
        geometry: { x: 0, y: 0, width: 100, height: 40, rotation: 0 },
      },
      parent: { kind: "page", id: page },
    },
  ]).createdIds[0];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
    board.destroy();
    model.dispose();
    doc.destroy();
  });
  await act(async () =>
    root.render(
      <BoardContext value={board}>
        <svg>{board.renderElement(board.children[0])}</svg>
      </BoardContext>
    )
  );
  const input = host.querySelector("input");
  if (!input) throw new Error("元素文本输入框未挂载");
  return { board, api, id, input, host, root, onDone };
}

it("已有输入框随画布只读切换禁用和恢复，无需重新挂载", async () => {
  const { board, input, host } = await mountInput();
  await act(async () => {
    board.readonly = true;
  });
  expect(input.readOnly).toBe(true);
  await act(async () => {
    board.readonly = false;
  });
  expect(input.readOnly).toBe(false);
  expect(host.querySelector("input")).toBe(input);
});

it("组合输入在失焦时拒写后保留草稿，不通知插件卸载输入框", async () => {
  const { board, api, id, input, host, onDone } = await mountInput();
  // 权限在组合输入期间改变，提交失败与 blur 回调发生在同一次事件分发中。
  await act(async () => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.value = "尚未保存的输入";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    board.readonly = true;
  });
  await act(async () => input.blur());
  expect(api.getElement(id)?.data.text).toBe("已保存");
  expect(input.value).toBe("尚未保存的输入");
  expect(input.readOnly).toBe(true);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(onDone).not.toHaveBeenCalled();
  expect(board.isEditingElements).toEqual([]);
});

it("Enter 和 Escape 各完成一次编辑，卸载聚焦输入框时清理登记", async () => {
  const { board, id, input, root, onDone } = await mountInput();
  for (const [index, key] of ["Enter", "Escape"].entries()) {
    await act(async () => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(onDone).toHaveBeenCalledTimes(index + 1);
    expect(board.isEditingElements).toEqual([]);
  }
  await act(async () => input.focus());
  expect(board.isEditingElements).toContain(id);
  await act(async () => root.render(null));
  expect(board.isEditingElements).toEqual([]);
});

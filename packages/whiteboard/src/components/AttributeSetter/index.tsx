import { useMemoizedFn } from "ahooks";
import { useRef, useSyncExternalStore } from "react";
import { useBoard, useSelection, usePresentationState } from "../../hooks";
import { BoardElement, Operation, FrameElement, type Selection } from "../../types";
import { SelectionContext } from "../../context";
import { BoardUtil, FrameUtil, PathUtil } from "../../utils";
import FloatingAttrBar from "./FloatingAttrBar";
import { TiltSetter } from "./TiltSetter";

const AttributeSetterContent = ({ suspended = false }: { suspended?: boolean }) => {
  const selection = useSelection();
  const board = useBoard();
  const inspectors = board.extensions?.inspectors ?? {};

  const { isPresentationMode } = usePresentationState();

  const onElementChange = useMemoizedFn((newElement: BoardElement) => {
    if (!selection || suspended) return;
    const path = PathUtil.getPathByElement(board, newElement);
    if (!path) return;

    // 注意：newElement 可能带有 children（例如 Frame/Column/mind-node），不能直接 set_node(newElement)。
    // 这里只允许 patch 当前节点自身属性，结构变化必须用 move/insert/remove 表达。
    const currentElement = PathUtil.getElementByPath(board, path);
    if (!currentElement) return;

    const ops: Operation[] = [
      ...BoardUtil.diffNodePatchOnly(currentElement, newElement, path),
      {
        type: "set_selection",
        properties: selection,
        newProperties: {
          ...selection,
          selectedElements: [newElement],
        },
      },
    ];
    board.apply(ops);
  });

  const onMultiElementsChange = useMemoizedFn((newElements: BoardElement[]) => {
    if (!selection || suspended) return;

    const ops: Operation[] = [];
    const selectedElements = selection.selectedElements;
    const notChangedElements = selectedElements.filter(
      el => !newElements.map(el => el.id).includes(el.id)
    );

    const capService = board.capabilityService;

    newElements.forEach(newElement => {
      const path = PathUtil.getPathByElement(board, newElement);
      if (!path) return;

      const currentElement = PathUtil.getElementByPath(board, path);
      if (!currentElement) return;

      // 容器（Frame/Column）与 RootOnly 元素（mind-node 根）移动时，
      // 子元素需要随容器一起平移：用子树平移 ops，避免 set_node 写入 children。
      ops.push(...capService.buildElementMoveOps(currentElement, newElement, path));
    });

    ops.push({
      type: "set_selection",
      properties: selection,
      newProperties: {
        ...selection,
        selectedElements: [...notChangedElements, ...newElements],
      },
    });
    if (ops.length > 0) {
      board.apply(ops);
    }
  });

  if (isPresentationMode) return null;

  if (!selection) return null;

  const frames = selection.selectedElements.filter(el => el.type === "frame");

  const validElements = selection.selectedElements.filter(
    el => !frames.some(frame => FrameUtil.isChildInFrame(frame as FrameElement, el))
  );

  if (selection.selectedElements.length > 1 && validElements.length <= 1) {
    return null;
  }

  const noArrowElements = validElements.filter(el => el.type !== "arrow");

  // 多选对齐时剔除任何容器（Frame/Column/MindNode 等）的内部元素，
  // 避免内部元素被独立平移破坏容器布局；容器自身移动已通过子树平移携带子元素。
  const containerDescendantIds = BoardUtil.getContainerDescendantIds(board);
  const alignElements = noArrowElements.filter(el => !containerDescendantIds.has(el.id));

  // 多选元素的情况：对齐 / 均分只作用于可对齐元素，笔触作用于全部选中元素（含连线）
  if (validElements.length > 1) {
    const MultiSelectComponent = inspectors.multiselect;
    if (!MultiSelectComponent) return null;
    return (
      <FloatingAttrBar elements={validElements}>
        <MultiSelectComponent
          elements={alignElements}
          sketchTargets={validElements}
          onChange={onMultiElementsChange}
        />
      </FloatingAttrBar>
    );
  }

  // 单选元素的情况
  if (validElements.length === 1) {
    const element = validElements[0];

    const Component = inspectors[element.type];
    const tiltMax = board.extensions?.getElementDefinition(element.type)?.interaction?.tilt?.max;

    if (Component || tiltMax) {
      return (
        <FloatingAttrBar elements={[element]}>
          {Component && <Component onChange={onElementChange} element={element} />}
          {tiltMax && <TiltSetter element={element} max={tiltMax} onChange={onElementChange} />}
        </FloatingAttrBar>
      );
    }
  }

  return null;
};

const AttributeSetter = () => {
  const board = useBoard(),
    selection = useSelection();
  const moving = useSyncExternalStore(
    board.framePresentation.subscribe,
    () => board.framePresentation.isMoving() || board.framePresentation.isRebasing(),
    () => false
  );
  const previous = useRef<Selection | null>(null);
  const visible = Boolean(selection?.selectedElements.length);
  if (visible)
    previous.current =
      selection?.selectedElements.length === 1 && selection.selectedElements[0].type === "frame"
        ? selection
        : null;
  const cached = previous.current;
  const id = cached?.selectedElements[0].id;
  const retain =
    !visible &&
    id &&
    board.children.some(node => node.id === id) &&
    (moving || board.selection.selectedElements.some(node => node.id === id));
  if (!visible && !retain) previous.current = null;
  const suspended = Boolean(retain);
  return (
    <SelectionContext.Provider value={suspended ? cached : selection}>
      <div style={{ visibility: suspended ? "hidden" : undefined }} inert={suspended || undefined}>
        <AttributeSetterContent suspended={suspended} />
      </div>
    </SelectionContext.Provider>
  );
};

export default AttributeSetter;

import { useAttributeI18n } from "../../../attributes-i18n";
import { useWhiteboardI18n } from "../../../i18n";
import { memo } from "react";
import { useMemoizedFn } from "ahooks";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  Group,
  Layers,
  MoveHorizontal,
  MoveVertical,
  Ungroup,
} from "lucide-react";
import { BoardElement } from "../../../index";
import { useBoard, useZoom } from "../../../hooks";
import {
  alignElements,
  canMatchSize,
  getWholeGroupId,
  isValid,
  matchElementsSize,
  type AlignKind,
} from "../../../utils";
import { AttrAction, AttrPopover, ChromeGap, Field } from "../../../chrome";
import { MultiSketchPopover } from "../SketchPopover";
import { LockButton } from "../EditActions";

interface MultiSelectSetterProps {
  /** 可对齐元素（已剔除连线、容器内部元素与锁定元素） */
  elements: BoardElement[];
  /** 批量笔触的作用范围：全部选中元素 */
  sketchTargets: BoardElement[];
  onChange: (elements: BoardElement[]) => void;
}

const ALIGN_ITEMS: readonly { kind: AlignKind; icon: typeof Layers }[] = [
  { kind: "left", icon: AlignStartVertical },
  { kind: "hcenter", icon: AlignCenterVertical },
  { kind: "right", icon: AlignEndVertical },
  { kind: "top", icon: AlignStartHorizontal },
  { kind: "vcenter", icon: AlignCenterHorizontal },
  { kind: "bottom", icon: AlignEndHorizontal },
];
const ALIGN_LABELS = {
  left: "menus.edit.alignLeft",
  hcenter: "menus.edit.alignHCenter",
  right: "menus.edit.alignRight",
  top: "menus.edit.alignTop",
  vcenter: "menus.edit.alignVCenter",
  bottom: "menus.edit.alignBottom",
} as const;

const MultiSelectSetter = memo((props: MultiSelectSetterProps) => {
  const { t: ta } = useAttributeI18n();
  const { t } = useWhiteboardI18n();
  const { elements, sketchTargets, onChange } = props;
  const canAlign = elements.length > 1;

  const zoom = useZoom();
  const board = useBoard();
  const wholeGroup = getWholeGroupId(board, sketchTargets);
  const run = (command: string) => {
    void board.extensions?.execute(command).catch(() => {});
  };
  const enabled = (command: string) => board.extensions?.isCommandEnabled(command) ?? false;
  const shortcut = (command: string) => board.extensions?.api.getShortcut(command) ?? undefined;

  const handleAlign = useMemoizedFn((kind: AlignKind) => {
    const moved = alignElements(board, elements, kind);
    if (moved.length) onChange(moved);
  });

  const handleMatch = useMemoizedFn((dimension: "width" | "height") => {
    const resized = matchElementsSize(elements, dimension);
    if (resized.length) onChange(resized);
  });

  // 横向均分：按 x 排序，相邻元素之间留固定间距
  const handleDistributeHorizontal = useMemoizedFn(() => {
    if (elements.length < 2) return;
    const sortedElements = [...elements].sort((a, b) => a.x - b.x);
    const newElements = [...sortedElements];
    const gap = 24 / zoom;
    let currentX = sortedElements[0].x;
    for (let i = 1; i < sortedElements.length; i++) {
      const prevElement = sortedElements[i - 1];
      const element = sortedElements[i];
      const newElement = board.moveElement(
        element,
        currentX + prevElement.width + gap - element.x,
        0
      );
      if (!newElement) continue;
      currentX = newElement.x;
      newElements[i] = newElement;
    }
    onChange(newElements.filter(isValid));
  });

  // 纵向均分：按 y 排序，相邻元素之间留固定间距
  const handleDistributeVertical = useMemoizedFn(() => {
    if (elements.length < 2) return;
    const sortedElements = [...elements].sort((a, b) => a.y - b.y);
    const newElements = [...sortedElements];
    const gap = 24 / zoom;
    let currentY = sortedElements[0].y;
    for (let i = 1; i < sortedElements.length; i++) {
      const prevElement = sortedElements[i - 1];
      const element = sortedElements[i];
      const newElement = board.moveElement(
        element,
        0,
        currentY + prevElement.height + gap - element.y
      );
      if (!newElement) continue;
      currentY = newElement.y;
      newElements[i] = newElement;
    }
    onChange(newElements.filter(isValid));
  });

  const canMatch = canMatchSize(elements);

  return (
    <>
      {canAlign && (
        <AttrPopover
          label={t("menus.edit.arrange")}
          icon={<Layers strokeWidth={1.75} />}
          width={232}
        >
          <Field label={ta("attributes.align")}>
            <div className="grid grid-cols-3 gap-0.5">
              {ALIGN_ITEMS.map(({ kind, icon: Icon }) => (
                <AttrAction
                  key={kind}
                  label={t(ALIGN_LABELS[kind])}
                  icon={<Icon strokeWidth={1.75} />}
                  onClick={() => handleAlign(kind)}
                />
              ))}
            </div>
          </Field>
          <Field label={t("menus.edit.distributeAndSize")}>
            <div className="grid grid-cols-4 gap-0.5">
              <AttrAction
                label={ta("attributes.distribute.horizontal")}
                icon={<AlignHorizontalDistributeCenter strokeWidth={1.75} />}
                onClick={handleDistributeHorizontal}
              />
              <AttrAction
                label={ta("attributes.distribute.vertical")}
                icon={<AlignVerticalDistributeCenter strokeWidth={1.75} />}
                onClick={handleDistributeVertical}
              />
              <AttrAction
                label={t("menus.edit.matchWidth")}
                icon={<MoveHorizontal strokeWidth={1.75} />}
                disabled={!canMatch}
                onClick={() => handleMatch("width")}
              />
              <AttrAction
                label={t("menus.edit.matchHeight")}
                icon={<MoveVertical strokeWidth={1.75} />}
                disabled={!canMatch}
                onClick={() => handleMatch("height")}
              />
            </div>
          </Field>
        </AttrPopover>
      )}
      {wholeGroup ? (
        <AttrAction
          label={t("menus.edit.ungroup")}
          kbd={shortcut("tau.selection.ungroup")}
          icon={<Ungroup strokeWidth={1.75} />}
          disabled={!enabled("tau.selection.ungroup")}
          onClick={() => run("tau.selection.ungroup")}
        />
      ) : (
        enabled("tau.selection.group") && (
          <AttrAction
            label={t("menus.edit.group")}
            kbd={shortcut("tau.selection.group")}
            icon={<Group strokeWidth={1.75} />}
            onClick={() => run("tau.selection.group")}
          />
        )
      )}
      <LockButton />
      <ChromeGap />
      <MultiSketchPopover elements={sketchTargets} />
    </>
  );
});

export default MultiSelectSetter;

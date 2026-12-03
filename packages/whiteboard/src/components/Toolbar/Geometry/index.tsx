import { useWhiteboardI18n } from "../../../i18n";
import { geometryLabel } from "../../../tool-i18n";
import type { WhiteboardToolProps } from "../../../extensions/api";
import { memo, useEffect, useState } from "react";
import { Popover } from "@tau/ui";

import { geometryItems, type GeometryItemConfig } from "./config";

import { useBoard, useActiveTool } from "../../../hooks";
import { transformPath } from "../../../utils";
import { ChromeButton, stopCanvasEvents } from "../../../chrome";
import { GEOMETRY_TOOL_ID } from "../../../constants/tools";

/** 当前形状的小图（按 Lucide 24×24 坐标内缩 3px，与相邻工具图标保持统一光学尺度与描边粗细） */
function ShapeGlyph({ geometryType }: { geometryType: string }) {
  const item = geometryItems.find(entry => entry.geometryType === geometryType) ?? geometryItems[0];
  return (
    <svg width={24} height={24} viewBox="0 0 24 24" className="overflow-visible">
      <g transform="translate(3 3)">
        {item.paths.map((path, index) => (
          <path
            key={index}
            d={transformPath(path, 18, 18)}
            fill="none"
            strokeWidth={1.75}
            strokeLinejoin="round"
            stroke="currentColor"
          />
        ))}
      </g>
    </svg>
  );
}

/** 形状：点开是形状图块（每行 5 格），选中后在画布上拖出 */
const Geometry = memo(({ run }: WhiteboardToolProps) => {
  const { t } = useWhiteboardI18n();
  const board = useBoard();
  const [open, setOpen] = useState(false);
  const active = useActiveTool() === GEOMETRY_TOOL_ID;
  const [shapeType, setShapeType] = useState(geometryItems[0].geometryType);

  // 图标跟随当前形状：任何入口（含本组件的 pick）激活工具都经 active-tool:change 同步
  useEffect(() => {
    const onToolChange = (id: string, options: Readonly<Record<string, unknown>> | null) => {
      if (id === GEOMETRY_TOOL_ID && typeof options?.geometryType === "string")
        setShapeType(options.geometryType);
    };
    board.on("active-tool:change", onToolChange);
    return () => board.off("active-tool:change", onToolChange);
  }, [board]);

  const pick = (item: GeometryItemConfig) => {
    run({
      ...item,
      geometryType: item.geometryType,
      defaultExtraInfo: item.defaultExtraInfo || {},
    });
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={v => {
        setOpen(v);
        // 再点一次已激活的形状工具 = 取消
        if (!v && active && !board.activeToolOptions) run();
      }}
      placement="bottom"
      arrow={false}
      className="min-w-0"
      trigger={
        <ChromeButton
          label={t("toolbar.geometry")}
          sub
          active={active}
          onClick={e => {
            if (active) {
              e.preventDefault();
              run();
            }
          }}
        >
          <ShapeGlyph geometryType={shapeType} />
        </ChromeButton>
      }
    >
      <div {...stopCanvasEvents} className="grid grid-cols-5 gap-1 p-1.5">
        {geometryItems.map(item => (
          <button
            key={item.geometryType}
            type="button"
            onClick={() => pick(item)}
            className="text-ink-2 hover:bg-hover hover:text-ink-1 flex h-[62px] w-16 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[10px] text-[11.5px]"
          >
            <svg width={20} height={20} viewBox="0 0 20 20" className="overflow-visible">
              {item.paths.map((path, index) => (
                <path
                  key={index}
                  d={transformPath(path, 20, 20)}
                  fill="none"
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  stroke="currentColor"
                />
              ))}
            </svg>
            {geometryLabel(item.geometryType, item.name, t)}
          </button>
        ))}
      </div>
    </Popover>
  );
});

export default Geometry;

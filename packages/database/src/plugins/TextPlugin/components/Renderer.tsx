import React, { memo, useRef, useState } from "react";
import { EditText } from "@tau/ui";
import { useMemoizedFn } from "ahooks";
import { Tooltip } from "@tau/ui";
import { CellValue, ColumnDef } from "../../../types";
import { textFieldModel } from "../model";
interface TextRendererProps {
  value: CellValue;
  column: ColumnDef;
}

const HOVER_DELAY = 1000;
const TextRenderer: React.FC<TextRendererProps> = memo(({ value, column }) => {
  const text = textFieldModel.toText(value, column);
  const [isHovering, setIsHovering] = useState(false);
  const cellRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);

  const onMouseLeave = useMemoizedFn(() => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    setIsHovering(false);
  });

  const onMouseEnter = useMemoizedFn(() => {
    timer.current = window.setTimeout(() => {
      setIsHovering(true);
    }, HOVER_DELAY);
  });

  return (
    <>
      <Tooltip
        open={isHovering}
        onOpenChange={setIsHovering}
        content={
          <EditText
            key={text}
            defaultValue={text}
            contentEditable={false}
            className="max-w-[200px] px-2 py-2"
          />
        }
      >
        <div
          ref={cellRef}
          className="box-border flex h-full w-full items-center overflow-hidden px-2 py-2 [[data-row-height=medium]_&]:items-start [[data-row-height=tall]_&]:items-start [[data-row-height=tall]_&]:py-1"
          onMouseEnter={onMouseEnter}
          onMouseLeave={onMouseLeave}
        >
          <EditText
            key={text}
            defaultValue={text}
            contentEditable={false}
            className="text-ink-1 text-tau-body block w-full overflow-hidden text-ellipsis whitespace-nowrap [[data-cell-highlight]_&]:text-inherit [[data-row-height=medium]_&]:line-clamp-[var(--table-text-lines,2)] [[data-row-height=medium]_&]:max-h-[var(--table-text-max-height,none)] [[data-row-height=medium]_&]:leading-[1.45] [[data-row-height=medium]_&]:break-words [[data-row-height=medium]_&]:whitespace-normal [[data-row-height=tall]_&]:line-clamp-[var(--table-text-lines,4)] [[data-row-height=tall]_&]:max-h-[var(--table-text-max-height,none)] [[data-row-height=tall]_&]:leading-[1.45] [[data-row-height=tall]_&]:break-words [[data-row-height=tall]_&]:whitespace-normal [[data-row-highlight=muted]_&]:text-inherit"
          />
        </div>
      </Tooltip>
    </>
  );
});

export default TextRenderer;

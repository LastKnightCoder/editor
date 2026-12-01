import React, { useState } from "react";
import { useMemoizedFn } from "ahooks";
import { Popover } from "@tau/ui";
import type { CellPlugin } from "../../types";
import { relationIdsOf } from "../../core/relations";
import Renderer from "./Renderer";
import { RelationPicker } from "./RelationPicker";

type EditorProps = React.ComponentProps<NonNullable<CellPlugin<unknown>["Editor"]>>;

/** 单元格内的关联编辑：格子保持胶囊显示，选择弹层贴着格子下沿展开 */
const Editor: React.FC<EditorProps> = ({
  value,
  column,
  onCellValueChange,
  onFinishEdit,
  autoOpen = false,
  readonly,
}) => {
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(autoOpen);
  const ids = relationIdsOf(value);
  const close = useMemoizedFn(() => {
    setOpen(false);
    onFinishEdit(true);
  });
  return (
    <div ref={setAnchor} className="h-full w-full" onClick={() => setOpen(true)}>
      <Renderer value={ids} column={column} />
      <Popover
        anchor={anchor}
        placement="bottom-start"
        open={open && !readonly}
        onOpenChange={next => {
          if (!next) close();
        }}
        arrow={false}
        className="w-auto p-0"
      >
        <RelationPicker column={column} value={ids} onChange={onCellValueChange} onClose={close} />
      </Popover>
    </div>
  );
};

export default Editor;

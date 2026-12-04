import React, { useState } from "react";
import { useMemoizedFn } from "ahooks";
import { Popover } from "@tau/ui";
import type { CellPlugin, ColumnDef } from "@tau/database";
import { normalizeContentLinkItems } from "./model";
import type { ContentLinkColumnConfig } from "./types";
import Renderer from "./Renderer";
import { ContentLinkPicker } from "./ContentLinkPicker";

type EditorProps = React.ComponentProps<NonNullable<CellPlugin<ContentLinkColumnConfig>["Editor"]>>;

/** 单元格内编辑：保持胶囊显示，选择弹层贴着单元格下沿展开 */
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
  const items = normalizeContentLinkItems(value);
  const close = useMemoizedFn(() => {
    setOpen(false);
    onFinishEdit(true);
  });

  return (
    <div ref={setAnchor} className="h-full w-full" onClick={() => setOpen(true)}>
      <Renderer
        value={items}
        column={column}
        readonly={readonly}
        onCellValueChange={onCellValueChange}
      />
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
        <ContentLinkPicker
          column={column as ColumnDef<ContentLinkColumnConfig>}
          value={items}
          onChange={onCellValueChange}
          onClose={close}
        />
      </Popover>
    </div>
  );
};

export default Editor;

import {
  ReactEditor,
  RenderElementProps,
  useSlateSelector,
  useSlateStatic,
  useReadOnly,
} from "slate-react";
import type { ListItemElement } from "../../../../types";
import { Editor, Element, Node, Transforms } from "slate";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, cn, mergeRefs } from "@tau/ui";
import { getCommandElementPath, OverlayBackDismiss, useElementView } from "@tau/editor/api";
import IconPicker from "../IconPicker";
import { IResourceService } from "@tau/shared/host-services";

interface IListItemProps {
  attributes: RenderElementProps["attributes"];
  element: ListItemElement;
  children: React.ReactNode;
}

const ListItem = (props: IListItemProps) => {
  const { attributes, children, element } = props;
  const { icon, iconType, iconUrl } = element;
  const view = useElementView(element);
  const isFold = view.value.isFold === true;
  const [isMultiline, setIsMultiline] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const listItemRef = useRef<HTMLLIElement>(null);

  const editor = useSlateStatic();
  const readonly = useReadOnly();
  const uploadResource = editor.tryGetService(IResourceService)?.upload;

  const isBulletedList = useSlateSelector(
    useCallback(
      (current: Editor) => {
        try {
          const path = ReactEditor.findPath(current, element);
          const parent = Node.get(current, path.slice(0, -1));
          return Element.isElement(parent) && parent.type === "bulleted-list";
        } catch {
          return false;
        }
      },
      [element]
    ),
    undefined,
    { deferred: true }
  );

  // 检测内容是否多行并测量第一行高度
  useEffect(() => {
    if (listItemRef.current) {
      const height = listItemRef.current.offsetHeight;

      // 找到下面的第一个 data-slate-node="element" children
      const firstLine = listItemRef.current.querySelector('[data-slate-node="element"]');
      const lineHeight = firstLine ? parseInt(getComputedStyle(firstLine).lineHeight) : 24;

      setIsMultiline(height > lineHeight * 2); // 如果高度超过2倍行高，认为是多行

      // 设置CSS变量，用于垂直线定位
      if (listItemRef.current) {
        listItemRef.current.style.setProperty("--first-line-height", `${lineHeight}px`);
      }
    }
  }, [children]);

  const handleOnClick = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!isFold && element.children.length < 2) return;
    if (!readonly) {
      const path = getCommandElementPath(editor, { element });
      if (!path) return;
      const focus = editor.selection?.focus.path;
      if (
        !isFold &&
        focus &&
        path.every((index, at) => focus[at] === index) &&
        focus[path.length] > 0
      )
        Transforms.select(editor, Editor.end(editor, [...path, 0]));
    }
    view.update({ isFold: !isFold });
  };

  const handleEmojiSelect = (emoji: string) => {
    if (readonly) return;
    const path = getCommandElementPath(editor, { element });
    if (!path) return;
    Transforms.setNodes(
      editor,
      {
        icon: emoji,
        iconType: "emoji",
        iconUrl: undefined,
      } as Partial<ListItemElement>,
      { at: path }
    );
    setPickerOpen(false);
  };

  const handleImageSelect = (url: string) => {
    if (readonly) return;
    const path = getCommandElementPath(editor, { element });
    if (!path) return;
    Transforms.setNodes(
      editor,
      {
        icon: undefined,
        iconType: "image",
        iconUrl: url,
      } as Partial<ListItemElement>,
      { at: path }
    );
    setPickerOpen(false);
  };

  const handleRemoveIcon = () => {
    if (readonly) return;
    const path = getCommandElementPath(editor, { element });
    if (!path) return;
    Transforms.setNodes(
      editor,
      {
        icon: undefined,
        iconType: undefined,
        iconUrl: undefined,
      } as Partial<ListItemElement>,
      { at: path }
    );
    setPickerOpen(false);
  };

  // 开合由 Popover 的触发器处理；这里只挡住冒泡，别让 Slate 把点击当成移动选区
  const handleBulletClick = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  const foldAble = element.children.length > 1;
  const hasIcon = iconType === "emoji" || iconType === "image";

  return (
    <li
      data-fold={isFold ? "fold" : "unfold"}
      data-multiline={isMultiline ? "true" : "false"}
      data-has-icon={hasIcon ? "true" : "false"}
      className={cn(
        "ed-list-item relative",
        // 内容超过一行时，从第一行底部起画左侧竖线（中心对齐 -0.875em 的标记中线）
        isMultiline &&
          "after:absolute after:-left-[0.915em] after:bottom-[0.5em] after:top-[var(--first-line-height,1.5em)] after:w-[0.08em] after:bg-[var(--ed-border)] after:content-['']"
      )}
      {...attributes}
      ref={mergeRefs(attributes.ref, listItemRef)}
    >
      {isBulletedList && (
        <Popover
          open={!readonly && pickerOpen}
          onOpenChange={setPickerOpen}
          arrow={false}
          placement="bottom-start"
          className="max-w-none overflow-hidden"
          trigger={
            <div
              contentEditable={false}
              className={cn(
                "absolute -left-[1.575em] top-[0.2em] z-[1] flex h-[1.4em] w-[1.4em] items-center justify-center rounded-[6px] transition-opacity duration-200 ease-in-out",
                !readonly && "cursor-pointer opacity-85 hover:opacity-100 active:opacity-70"
              )}
              onClick={handleBulletClick}
            >
              {hasIcon && (
                <div className="flex h-full w-full items-center justify-center">
                  {iconType === "emoji" && (
                    <span className="text-[1.1em] leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.08)]">
                      {icon}
                    </span>
                  )}
                  {iconType === "image" && iconUrl && (
                    <img
                      src={iconUrl}
                      alt="icon"
                      className="h-[18px] w-[18px] rounded-[4px] object-cover"
                    />
                  )}
                </div>
              )}
            </div>
          }
        >
          <OverlayBackDismiss
            open={!readonly && pickerOpen}
            onDismiss={() => setPickerOpen(false)}
          />
          {!readonly && pickerOpen && (
            <IconPicker
              onEmojiSelect={handleEmojiSelect}
              onImageSelect={handleImageSelect}
              onRemoveIcon={hasIcon ? handleRemoveIcon : undefined}
              uploadResource={uploadResource}
              hasIcon={hasIcon}
            />
          )}
        </Popover>
      )}
      <div
        contentEditable={false}
        data-list-fold-control
        className={cn(
          "absolute top-[0.9em] h-[0.625em] w-[0.625em]",
          isBulletedList ? "-left-[1.95em]" : "-left-[2.05em]"
        )}
        onMouseDown={event => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={handleOnClick}
      >
        {/* 折叠三角：可折叠时在列表项悬停时出现 */}
        <div
          contentEditable={false}
          className={cn(
            "hidden h-0 w-0 border-[0.3125em] border-solid border-transparent border-t-[var(--ed-text-secondary)]",
            isFold ? "-translate-y-[0.3125em] -rotate-90" : "-translate-y-[0.15625em]",
            (isFold || foldAble) && "cursor-pointer"
          )}
          data-list-fold-reveal={isFold || foldAble || undefined}
        />
      </div>
      <div data-list-content>{children}</div>
    </li>
  );
};

export default ListItem;

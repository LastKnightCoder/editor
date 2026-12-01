import { useLayoutEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import {
  bindTextFieldTextarea,
  formatTextFieldInputFailure,
  type TextFieldInputFailure,
} from "@tau/editor/text-field-input";
import { useBoard } from "../hooks/useBoard";
import { useReadonly } from "../hooks/useReadonly";
import { useNodeI18n } from "../nodes-i18n";
import { useWhiteboardAPI } from "../extensions/authorApi";
import type { ElementTextFieldProps } from "../extensions/elementTextFieldService";

/** ElementTextField 的宿主实现：按字符增量写入、输入法与撤销重做走字段历史，失焦不整段覆盖。 */
export function ElementFieldInput({
  elementId,
  field,
  multiline = false,
  autoFocus = false,
  placeholder,
  className,
  style,
  "aria-label": ariaLabel,
  onDone,
}: ElementTextFieldProps) {
  const api = useWhiteboardAPI();
  const board = useBoard();
  const { locale } = useNodeI18n();
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [value, setValue] = useState("");
  const [failure, setFailure] = useState<TextFieldInputFailure>();
  const failed = useRef(false);
  const readonly = useReadonly() || api.readonly || !!failure;

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    failed.current = false;
    setFailure(undefined);
    const handle = api.getTextBinding(elementId, field);
    const binding = bindTextFieldTextarea(element, handle, setValue, (_message, reason) => {
      failed.current = true;
      setFailure(reason);
    });
    return () => {
      binding.dispose();
      handle.dispose();
    };
  }, [api, elementId, field]);

  useLayoutEffect(() => {
    if (!autoFocus || api.readonly) return;
    input.current?.focus();
    input.current?.select();
  }, [autoFocus, api]);

  // 编辑期间登记到 isEditingElements，画布快捷键、粘贴与 Escape 退出工具都会让位
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    const enter = () => {
      board.isEditingElements = [
        ...board.isEditingElements.filter(id => id !== elementId),
        elementId,
      ];
    };
    const leave = () => {
      board.isEditingElements = board.isEditingElements.filter(id => id !== elementId);
      board.document?.splitHistory();
    };
    if (document.activeElement === element) enter();
    element.addEventListener("focus", enter);
    element.addEventListener("blur", leave);
    return () => {
      element.removeEventListener("focus", enter);
      element.removeEventListener("blur", leave);
      if (document.activeElement === element) leave();
    };
  }, [board, elementId]);

  const stop = (event: SyntheticEvent) => event.stopPropagation();
  const shared = {
    ref: input,
    className,
    style,
    placeholder,
    readOnly: readonly,
    "aria-label": ariaLabel ?? field,
    "aria-invalid": !!failure,
    // 编辑中的指针操作用于放置光标与选字，不交给画布做选择或拖动
    onPointerDown: stop,
    onMouseDown: stop,
    onDoubleClick: stop,
    onBlur: () => {
      // 原生 blur 会先提交组合输入；同步拒写时不能通知插件卸载尚未保存的草稿。
      if (!failed.current) onDone?.();
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape" || (event.key === "Enter" && !multiline)) {
        event.preventDefault();
        event.stopPropagation();
        input.current?.blur();
      }
    },
  };
  return (
    <>
      {multiline ? (
        <textarea {...shared} />
      ) : (
        <input {...shared} size={Math.max(1, value.length)} />
      )}
      {failure && (
        <span role="alert" className="text-tau-caption text-ink-2">
          {formatTextFieldInputFailure(failure, locale)}
        </span>
      )}
    </>
  );
}

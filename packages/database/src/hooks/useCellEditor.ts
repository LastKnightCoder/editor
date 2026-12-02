import { useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { CellValue, ValidationRule } from "../types";
import { validateCellValue } from "./useValidation";

function useCellEditor(
  initialValue: CellValue,
  onSave: (value: CellValue, original: CellValue) => boolean | void | Promise<boolean | void>,
  validation?: ValidationRule,
  storedValue: CellValue = initialValue
) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftValue, setDraftValue] = useState<CellValue>(initialValue);
  // 编辑器常在同一事件里先回调新值、再结束编辑，保存必须读到同一拍的最新草稿
  const latestDraftRef = useRef<CellValue>(initialValue);
  const editingBase = useRef({ display: initialValue, stored: storedValue });
  const currentValue = useRef({ display: initialValue, stored: storedValue });
  currentValue.current = { display: initialValue, stored: storedValue };
  const saving = useRef(false);

  const updateDraft = (value: CellValue) => {
    latestDraftRef.current = value;
    setDraftValue(value);
  };

  const startEditing = useMemoizedFn(() => {
    editingBase.current = { display: initialValue, stored: storedValue };
    setIsEditing(true);
    updateDraft(initialValue);
  });

  const handleSave = useMemoizedFn(async () => {
    if (saving.current) return;
    saving.current = true;
    try {
      if (JSON.stringify(latestDraftRef.current) !== JSON.stringify(editingBase.current.display)) {
        const applied = await onSave(latestDraftRef.current, editingBase.current.stored);
        if (applied === false) {
          editingBase.current = currentValue.current;
          return;
        }
      }
      setIsEditing(false);
    } finally {
      saving.current = false;
    }
  });

  const handleCancel = useMemoizedFn(() => {
    setIsEditing(false);
    updateDraft(initialValue);
  });

  const handleChange = useMemoizedFn((newValue: CellValue) => {
    updateDraft(newValue);
  });

  /** 结束编辑：最新草稿校验通过则保存，否则还原 */
  const finishEdit = useMemoizedFn(() => {
    if (validateCellValue(latestDraftRef.current, validation)) handleCancel();
    else handleSave();
  });

  return {
    isEditing,
    draftValue,
    startEditing,
    handleSave,
    handleCancel,
    handleChange,
    finishEdit,
  };
}

export default useCellEditor;

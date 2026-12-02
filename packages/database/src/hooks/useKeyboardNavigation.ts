import { useEffect, type RefObject } from "react";
import { isEditableTarget } from "@tau/ui";
import { useMemoizedFn } from "ahooks";
import { Direction } from "../DatabaseStore";

type DirectionString = "up" | "down" | "left" | "right";

export const useKeyboardNavigation = (
  onMove: (direction: DirectionString | Direction, extend: boolean) => void,
  onEdit: (e: KeyboardEvent) => void,
  scope?: RefObject<HTMLElement | null>,
  onClear?: (e: KeyboardEvent) => void
) => {
  const handleKeyDown = useMemoizedFn((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.altKey ||
      e.metaKey ||
      e.ctrlKey ||
      isEditableTarget(e.target) ||
      (e.target instanceof Element &&
        e.target.closest('button, a[href], [role="button"], [role="menu"], [role="dialog"]')) ||
      (scope && (!(e.target instanceof Node) || !scope.current?.contains(e.target)))
    ) {
      return;
    }

    switch (e.key) {
      case "ArrowUp":
        onMove("up", e.shiftKey);
        break;
      case "ArrowDown":
        onMove("down", e.shiftKey);
        break;
      case "ArrowLeft":
        onMove("left", e.shiftKey);
        break;
      case "ArrowRight":
        onMove("right", e.shiftKey);
        break;
      case "Enter":
      case " ":
        onEdit(e);
        break;
      case "Backspace":
      case "Delete":
        onClear?.(e);
        break;
    }
  });

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [handleKeyDown]);
};

export default useKeyboardNavigation;

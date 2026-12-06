import { useTextExtension } from "../../extensions/text";
import { useEditingElementCleanup } from "../../hooks/useEditingElementCleanup";
import { If as If } from "@tau/ui";

import { Editor, EditorRef } from "@tau/editor";
import type { IHotKeyConfig } from "@tau/editor";
import classNames from "classnames";
import { Descendant, Node } from "slate";
import { useEffect, memo, useMemo, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { useSelectState, useBoard, useSketch, useIsLowZoom } from "../../hooks";
import { ArrowElement, BoardElement, EArrowLineType } from "../../types";
import Arrow from "../Arrow";
import ArrowActivePoint from "./ArrowActivePoint";
import ArrowMidPointHandle from "./ArrowMidPointHandle";
import ArrowWaypointHandles from "./ArrowWaypointHandles";
import { ArrowUtil, BoardUtil, PathUtil } from "../../utils";
import { getArrowDisplayColor } from "../../utils/color";
import useTheme from "../../hooks/useTheme";
import { getLabelAnchorByPath, offsetAnchorAlongNormal } from "./labelGeometry";
import { handTextClass } from "../../utils/sketch";
import { fontScaleStyle, resolveFontScale } from "../../utils/fontScale";
import { mindRelationOpacity } from "../../utils/mindRelation";
import { sanitizeOrthogonalWaypoints } from "../../utils/orthogonalWaypoints";
const styles = {
  descriptionContainer: "pointer-events-auto inline-flex h-fit w-fit items-center justify-start",
  descriptionEditor: "min-h-9 w-fit rounded-tau-sm",
  readonly: "[&_[data-slate-editor]]:cursor-pointer",
};

interface ArrowElementProps {
  element: ArrowElement;
}

const ARROW_LABEL_MIN_WIDTH = 80;
const ARROW_LABEL_MAX_WIDTH = 420;
const ARROW_LABEL_MIN_HEIGHT = 36;
const ARROW_LABEL_READONLY_MIN_WIDTH = 1;
const ARROW_LABEL_RENDER_PADDING = 6;
const ARROW_LABEL_EDITOR_PADDING_Y = 4;
const ARROW_LABEL_NORMAL_GAP = 1;
const ARROW_LABEL_WIDTH_BUFFER = 2;

const createEmptyDescription = (): Descendant[] => {
  return [
    {
      type: "paragraph",
      children: [
        {
          type: "formatted",
          text: "",
        },
      ],
    },
  ];
};

const normalizeDescription = (description?: Descendant[]): Descendant[] => {
  if (!description || description.length === 0) {
    return createEmptyDescription();
  }
  return description;
};

const serializeDescription = (description: Descendant[]) => {
  return JSON.stringify(description);
};

const isDescriptionEmpty = (description: Descendant[]) => {
  return description.every(node => Node.string(node).trim().length === 0);
};

const clampLabelWidth = (width: number, minWidth: number) => {
  return Math.min(ARROW_LABEL_MAX_WIDTH, Math.max(minWidth, width));
};

const measureLabelBoxByClone = (
  editor: HTMLElement,
  minWidth: number
): { width: number; height: number } | null => {
  if (typeof document === "undefined") return null;

  const clone = editor.cloneNode(true) as HTMLElement;
  clone.style.position = "fixed";
  clone.style.left = "-99999px";
  clone.style.top = "-99999px";
  clone.style.visibility = "hidden";
  clone.style.pointerEvents = "none";
  clone.style.zIndex = "-1";
  clone.style.width = "max-content";
  clone.style.maxWidth = "none";
  clone.style.height = "auto";
  clone.style.minWidth = `${minWidth}px`;
  clone.style.minHeight = `${ARROW_LABEL_MIN_HEIGHT}px`;
  clone.style.boxSizing = "border-box";

  document.body.appendChild(clone);
  try {
    const naturalWidth = Math.ceil(Math.max(clone.offsetWidth, clone.scrollWidth));
    const nextWidth = clampLabelWidth(naturalWidth, minWidth);

    clone.style.width = `${nextWidth}px`;
    clone.style.maxWidth = `${nextWidth}px`;
    clone.style.height = "auto";

    const nextHeight = Math.max(
      ARROW_LABEL_MIN_HEIGHT,
      Math.ceil(Math.max(clone.offsetHeight, clone.scrollHeight))
    );
    return { width: nextWidth, height: nextHeight };
  } finally {
    if (clone.parentNode) {
      clone.parentNode.removeChild(clone);
    }
  }
};

const ArrowElementComponent = memo((props: ArrowElementProps) => {
  const { element } = props;
  const {
    id,
    points,
    lineWidth,
    lineType,
    source,
    target,
    dashed,
    dashArray,
    animated,
    animationSpeed,
    midPoint,
    waypoints,
    description,
  } = element;

  const board = useBoard();
  useEditingElementCleanup(id);
  const text = useTextExtension();
  const { isSelected } = useSelectState(element.id);
  const isLowZoom = useIsLowZoom();
  const sketch = useSketch(element);
  const { isDark } = useTheme();
  const editorRef = useRef<EditorRef>(null);
  const descriptionContainerRef = useRef<HTMLDivElement>(null);
  const isEditingDescriptionRef = useRef(false);
  const [isEditingDescription, setIsEditingDescription] = useState(() =>
    board.isEditingElements.includes(id)
  );
  const normalizedDescription = useMemo(() => normalizeDescription(description), [description]);
  const [draftDescription, setDraftDescription] = useState<Descendant[]>(normalizedDescription);
  const descriptionIsEmpty = useMemo(() => {
    return isDescriptionEmpty(draftDescription);
  }, [draftDescription]);
  const shouldRenderDescription = isEditingDescription || !descriptionIsEmpty;
  const renderLabel =
    shouldRenderDescription && !(isLowZoom && !isEditingDescription && !isSelected);
  const collaborativeDocument = renderLabel ? board.document?.textDocument(id) : undefined;
  const [descriptionRevision, setDescriptionRevision] = useState(0);
  const [labelBoxSize, setLabelBoxSize] = useState(() => ({
    width: board.isEditingElements.includes(id)
      ? ARROW_LABEL_MIN_WIDTH
      : ARROW_LABEL_READONLY_MIN_WIDTH,
    height: ARROW_LABEL_MIN_HEIGHT,
  }));

  const displayColor = getArrowDisplayColor(element, isDark);
  const relationOpacity = mindRelationOpacity(board, element);
  const hasManualWaypoints = sanitizeOrthogonalWaypoints(waypoints).length > 0;
  // 正交线在自动路由模式下，走廊内有障碍物移动时同步重算避障路径（仅在走廊签名变化时触发重渲）
  const [routeRevision, setRouteRevision] = useState(0);
  const routeSigRef = useRef("");
  const elementRef = useRef(element);
  elementRef.current = element;
  useEffect(() => {
    if (lineType !== EArrowLineType.ORTHOGONAL || hasManualWaypoints) return;
    const check = () => {
      const nextCtx = ArrowUtil.getOrthogonalRouteContext(
        board,
        id => BoardUtil.getElementById(board, id),
        elementRef.current
      );
      const sig = ArrowUtil.getOrthogonalRouteSignature(nextCtx);
      if (sig !== routeSigRef.current) {
        routeSigRef.current = sig;
        setRouteRevision(prev => prev + 1);
      }
    };
    board.on("value:change", check);
    return () => {
      board.off("value:change", check);
    };
  }, [board, lineType, hasManualWaypoints]);

  // 只有正交线按端点倾斜与避障上下文调整路径；其余线型不读，避免每次渲染查找元素
  const { sourceRotation, targetRotation } =
    lineType === EArrowLineType.ORTHOGONAL
      ? ArrowUtil.getBoundRotations(board, id => BoardUtil.getElementById(board, id), element)
      : { sourceRotation: 0, targetRotation: 0 };
  const routeContext = useMemo(() => {
    if (lineType !== EArrowLineType.ORTHOGONAL || hasManualWaypoints) return undefined;
    const ctx = ArrowUtil.getOrthogonalRouteContext(
      board,
      id => BoardUtil.getElementById(board, id),
      element
    );
    routeSigRef.current = ArrowUtil.getOrthogonalRouteSignature(ctx);
    return ctx;
    // routeRevision 驱动走廊障碍变化后重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, element, hasManualWaypoints, lineType, routeRevision]);

  const orthogonalPoints = useMemo(() => {
    if (lineType !== EArrowLineType.ORTHOGONAL || points.length !== 2) return null;
    return ArrowUtil.getCachedOrthogonalPoints(
      board,
      id => BoardUtil.getElementById(board, id),
      element
    );
    // routeRevision 驱动自动避障重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, element, lineType, points.length, routeRevision]);

  const labelPath = useMemo(() => {
    if (orthogonalPoints) {
      return ArrowUtil.pointsToPolylinePath(orthogonalPoints);
    }
    return ArrowUtil.getArrowPath({
      lineType,
      points,
      sourceMarker: source.marker,
      targetMarker: target.marker,
      sourceConnectId: source.connectId,
      targetConnectId: target.connectId,
      sourceCustomOffset: source.customOffset,
      targetCustomOffset: target.customOffset,
      midPoint,
      waypoints,
      sourceRotation,
      targetRotation,
      routeContext,
    });
  }, [
    orthogonalPoints,
    routeContext,
    sourceRotation,
    targetRotation,
    lineType,
    midPoint,
    waypoints,
    points,
    source.connectId,
    source.customOffset,
    source.marker,
    target.connectId,
    target.customOffset,
    target.marker,
  ]);
  const labelAnchor = useMemo(() => {
    return getLabelAnchorByPath(labelPath, points);
  }, [labelPath, points]);
  const displayAnchor = useMemo(() => {
    if (!labelAnchor) return null;
    if (isEditingDescription) return labelAnchor;
    const offset = labelBoxSize.height / 2 - ARROW_LABEL_EDITOR_PADDING_Y + ARROW_LABEL_NORMAL_GAP;
    return offsetAnchorAlongNormal(labelAnchor, offset);
  }, [labelAnchor, isEditingDescription, labelBoxSize.height]);
  const descriptionMinWidth =
    isEditingDescription && descriptionIsEmpty
      ? ARROW_LABEL_MIN_WIDTH
      : ARROW_LABEL_READONLY_MIN_WIDTH;
  const measureDescriptionBox = useMemoizedFn(() => {
    const editor = editorRef.current?.getEditableElement();
    if (!editor) return;

    const measured =
      measureLabelBoxByClone(editor, descriptionMinWidth) ??
      (() => {
        const width = Math.max(editor.offsetWidth, editor.scrollWidth);
        const height = Math.max(editor.offsetHeight, editor.scrollHeight);
        return {
          width: clampLabelWidth(Math.ceil(width), descriptionMinWidth),
          height: Math.max(ARROW_LABEL_MIN_HEIGHT, Math.ceil(height)),
        };
      })();

    setLabelBoxSize(prev => {
      if (prev.width === measured.width && prev.height === measured.height) {
        return prev;
      }
      return measured;
    });
  });
  const fontScale = resolveFontScale(element);
  const descriptionEditorStyle = useMemo(() => {
    const base: React.CSSProperties = {
      color: isDark ? "#f3f4f6" : "#111827",
      width: "fit-content",
      minWidth: Math.min(labelBoxSize.width + ARROW_LABEL_WIDTH_BUFFER, ARROW_LABEL_MAX_WIDTH),
      maxWidth: ARROW_LABEL_MAX_WIDTH,
      minHeight: ARROW_LABEL_MIN_HEIGHT,
      height: "auto",
      boxSizing: "border-box",
      overflow: "visible",
      padding: `${ARROW_LABEL_EDITOR_PADDING_Y}px 8px`,
      ...fontScaleStyle(fontScale),
    };
    if (isEditingDescription) {
      return {
        ...base,
        background: isDark ? "rgba(30, 41, 59, 0.88)" : "rgba(255, 255, 255, 0.9)",
        border: `1px solid ${isDark ? "rgba(148, 163, 184, 0.32)" : "rgba(148, 163, 184, 0.28)"}`,
        boxShadow: isDark ? "0 2px 8px rgba(2, 6, 23, 0.45)" : "0 1px 4px rgba(15, 23, 42, 0.18)",
      } as React.CSSProperties;
    }
    return {
      ...base,
      textShadow: isDark
        ? "0 1px 2px rgba(2, 6, 23, 0.9), 0 0 4px rgba(2, 6, 23, 0.7)"
        : "0 1px 2px rgba(255, 255, 255, 0.95), 0 0 4px rgba(255, 255, 255, 0.85)",
    } as React.CSSProperties;
  }, [labelBoxSize.width, isDark, isEditingDescription, fontScale]);
  const labelRenderBoxSize = useMemo(() => {
    return {
      width: labelBoxSize.width + ARROW_LABEL_WIDTH_BUFFER + ARROW_LABEL_RENDER_PADDING * 2,
      height: labelBoxSize.height + ARROW_LABEL_RENDER_PADDING * 2,
    };
  }, [labelBoxSize.height, labelBoxSize.width]);
  const descriptionContainerStyle = useMemo(() => {
    return {
      padding: ARROW_LABEL_RENDER_PADDING,
    } as React.CSSProperties;
  }, []);

  const handleElementsRemove = useMemoizedFn((elements: BoardElement[]) => {
    if (elements.some(removedElement => removedElement.id === id)) {
      setIsEditingDescription(false);
      isEditingDescriptionRef.current = false;
      removeEditingElement();
      return;
    }

    const sourceBindElement = elements.find(element => element.id === source?.bindId);
    const targetBindElement = elements.find(element => element.id === target?.bindId);

    if (sourceBindElement || targetBindElement) {
      const newElement = {
        ...element,
        source: sourceBindElement ? { marker: element.source.marker } : element.source,
        target: targetBindElement ? { marker: element.target.marker } : element.target,
      };
      const path = PathUtil.getPathByElement(board, element);
      if (!path) return;

      const ops = BoardUtil.diffNodePatchOnly(element, newElement, path);
      if (ops.length > 0) {
        board.apply(ops);
      }
    }
  });

  const addEditingElement = useMemoizedFn(() => {
    board.isEditingElements = [
      ...board.isEditingElements.filter(editingId => editingId !== id),
      id,
    ];
  });

  const removeEditingElement = useMemoizedFn(() => {
    board.isEditingElements = board.isEditingElements.filter(editingId => editingId !== id);
  });

  const selectCurrentArrow = useMemoizedFn(() => {
    const currentArrow = (BoardUtil.getElementById(board, id) as ArrowElement | null) || element;
    board.apply(
      [
        {
          type: "set_selection",
          properties: board.selection,
          newProperties: {
            selectArea: null,
            selectedElements: [currentArrow],
          },
        },
      ],
      false
    );
  });

  const commitDescription = useMemoizedFn(() => {
    if (collaborativeDocument) return;
    const currentArrow = BoardUtil.getElementById(board, id) as ArrowElement | null;
    if (!currentArrow || currentArrow.locked || board.readonly) return;

    const nextDescription = normalizeDescription(draftDescription);
    const prevDescription = normalizeDescription(currentArrow.description);
    if (serializeDescription(prevDescription) === serializeDescription(nextDescription)) {
      return;
    }

    const path = PathUtil.getPathByElement(board, currentArrow);
    if (!path) return;

    board.apply(
      {
        type: "set_node",
        path,
        properties: {
          description: currentArrow.description,
        },
        newProperties: {
          description: nextDescription,
        },
      },
      true
    );
  });

  const finishEditingDescription = useMemoizedFn((options?: { selectArrow?: boolean }) => {
    const shouldSelectArrow = options?.selectArrow ?? true;
    if (!isEditingDescriptionRef.current) return;
    isEditingDescriptionRef.current = false;
    setIsEditingDescription(false);
    removeEditingElement();
    editorRef.current?.deselect();
    commitDescription();
    if (shouldSelectArrow) {
      selectCurrentArrow();
    }
  });

  const startEditingDescription = useMemoizedFn(() => {
    if (board.readonly || element.locked) return;
    setIsEditingDescription(true);
    isEditingDescriptionRef.current = true;
    addEditingElement();
    setTimeout(() => {
      editorRef.current?.focus();
    });
  });

  const handleDescriptionChange = useMemoizedFn((value: Descendant[]) => {
    setDraftDescription(value);
  });

  const handleDescriptionFocus = useMemoizedFn(() => {
    addEditingElement();
  });

  const handleDescriptionBlur = useMemoizedFn(() => {
    setTimeout(() => {
      finishEditingDescription();
    }, 100);
  });

  const handleArrowDoubleClick = useMemoizedFn((event: React.MouseEvent<SVGGElement>) => {
    event.stopPropagation();
    startEditingDescription();
  });

  const handleDescriptionClick = useMemoizedFn(
    (event: React.MouseEvent<SVGForeignObjectElement>) => {
      event.stopPropagation();
      selectCurrentArrow();
    }
  );

  const handleDescriptionDoubleClick = useMemoizedFn(
    (event: React.MouseEvent<SVGForeignObjectElement>) => {
      event.stopPropagation();
      startEditingDescription();
    }
  );

  const handleDescriptionPointerDown = useMemoizedFn(
    (event: React.PointerEvent<SVGForeignObjectElement>) => {
      event.stopPropagation();
      if (!isEditingDescriptionRef.current) {
        selectCurrentArrow();
      }
    }
  );

  const descriptionHotkeyConfigs = useMemo<IHotKeyConfig[]>(
    () => [
      {
        hotKey: "enter",
        action: (_editor, event) => {
          if (!isEditingDescriptionRef.current) return;
          if (event.nativeEvent.isComposing) return;
          if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
          event.preventDefault();
          event.stopPropagation();
          finishEditingDescription();
        },
      },
    ],
    [finishEditingDescription]
  );

  useEffect(() => {
    board.on("element:remove", handleElementsRemove);
    return () => {
      board.off("element:remove", handleElementsRemove);
    };
  }, [board, handleElementsRemove]);

  useEffect(() => {
    const handleOpenDescriptionEditor = (payload: { id?: string }) => {
      if (payload?.id !== id) return;
      startEditingDescription();
    };

    board.on("tau.arrow.description-edit", handleOpenDescriptionEditor);
    return () => {
      board.off("tau.arrow.description-edit", handleOpenDescriptionEditor);
    };
  }, [board, id, startEditingDescription]);

  useEffect(() => {
    if (isEditingDescriptionRef.current) return;
    setDraftDescription(normalizedDescription);
    setDescriptionRevision(revision => revision + 1);
  }, [normalizedDescription]);

  useEffect(() => {
    isEditingDescriptionRef.current = isEditingDescription;
  }, [isEditingDescription]);

  useEffect(() => {
    if (!renderLabel) return;

    let frameId = 0;
    let resizeObserver: ResizeObserver | null = null;

    const setupResizeObserver = () => {
      const editor = editorRef.current?.getEditableElement();
      if (!editor) {
        frameId = requestAnimationFrame(setupResizeObserver);
        return;
      }

      measureDescriptionBox();
      resizeObserver = new ResizeObserver(() => {
        measureDescriptionBox();
      });
      resizeObserver.observe(editor);
    };

    frameId = requestAnimationFrame(setupResizeObserver);
    window.addEventListener("resize", measureDescriptionBox);

    return () => {
      if (frameId) {
        cancelAnimationFrame(frameId);
      }
      window.removeEventListener("resize", measureDescriptionBox);
      resizeObserver?.disconnect();
    };
  }, [descriptionRevision, isEditingDescription, measureDescriptionBox, renderLabel]);

  useEffect(() => {
    if (!renderLabel) return;
    const frameId = requestAnimationFrame(() => {
      measureDescriptionBox();
    });
    return () => {
      cancelAnimationFrame(frameId);
    };
    // 画风或字号切换会改变文字尺寸，标签气泡要重新测量
  }, [draftDescription, measureDescriptionBox, renderLabel, sketch.enabled, fontScale]);

  useEffect(() => {
    if (!isEditingDescription) return;

    const handleGlobalPointerDownCapture = (event: PointerEvent) => {
      const container = descriptionContainerRef.current;
      const target = event.target;
      if (!container || !(target instanceof globalThis.Node)) return;
      if (container.contains(target)) return;
      finishEditingDescription({ selectArrow: false });
    };

    document.addEventListener("pointerdown", handleGlobalPointerDownCapture, true);

    return () => {
      document.removeEventListener("pointerdown", handleGlobalPointerDownCapture, true);
    };
  }, [finishEditingDescription, isEditingDescription]);

  return (
    <g onDoubleClick={handleArrowDoubleClick} opacity={relationOpacity}>
      <Arrow
        points={points}
        path={labelPath}
        lineColor={displayColor}
        lineWidth={lineWidth}
        lineType={lineType}
        sourceMarker={source.marker}
        targetMarker={target.marker}
        sourceConnectId={source.connectId}
        targetConnectId={target.connectId}
        sourceCustomOffset={source.customOffset}
        targetCustomOffset={target.customOffset}
        sketch={sketch}
        dashed={dashed}
        dashArray={dashArray}
        animated={animated}
        animationSpeed={animationSpeed}
        midPoint={midPoint}
        waypoints={waypoints}
        sourceRotation={sourceRotation}
        targetRotation={targetRotation}
        routeContext={routeContext}
      />
      {renderLabel && displayAnchor && (
        <foreignObject
          x={displayAnchor.x - labelRenderBoxSize.width / 2}
          y={displayAnchor.y - labelRenderBoxSize.height / 2}
          width={labelRenderBoxSize.width}
          height={labelRenderBoxSize.height}
          transform={
            isEditingDescription
              ? undefined
              : `rotate(${displayAnchor.angle} ${displayAnchor.x} ${displayAnchor.y})`
          }
          className="border-none"
          onPointerDown={handleDescriptionPointerDown}
          onClick={handleDescriptionClick}
          onDoubleClick={handleDescriptionDoubleClick}
        >
          <div
            ref={descriptionContainerRef}
            style={descriptionContainerStyle}
            className={classNames(styles.descriptionContainer, {
              [styles.readonly]: !isEditingDescription,
            })}
          >
            <Editor
              key={collaborativeDocument ? id : descriptionRevision}
              ref={editorRef}
              initValue={draftDescription}
              document={collaborativeDocument}
              onChange={collaborativeDocument ? undefined : handleDescriptionChange}
              onFocus={handleDescriptionFocus}
              onBlur={handleDescriptionBlur}
              readonly={!isEditingDescription || element.locked || board.readonly}
              hotkeyConfigs={descriptionHotkeyConfigs}
              kit={text.kit()}
              className={classNames(styles.descriptionEditor, handTextClass(sketch))}
              style={descriptionEditorStyle}
            />
          </div>
        </foreignObject>
      )}
      <If condition={isSelected && !element.locked && !board.readonly}>
        {points.map((point, index) => (
          <ArrowActivePoint
            key={index}
            arrowElement={element}
            point={point}
            outerFill={displayColor}
            index={index}
          />
        ))}
        {/* 中间点手柄（仅对 STRAIGHT 类型的两点直线显示） */}
        <ArrowMidPointHandle arrowElement={element} />
        {/* 正交线段中点手柄（编辑标签时隐藏以免遮挡） */}
        {!isEditingDescription && orthogonalPoints && (
          <ArrowWaypointHandles
            arrowElement={element}
            resolvedPoints={orthogonalPoints}
            sourceRotation={sourceRotation}
            targetRotation={targetRotation}
          />
        )}
      </If>
    </g>
  );
});

export default ArrowElementComponent;

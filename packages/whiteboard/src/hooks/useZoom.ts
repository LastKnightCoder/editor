import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import { BoardContext, BoardStateContext } from "../context";

/**
 * 缩放值订阅。只关心 zoom 的组件（低缩放降级渲染、连接点尺寸换算）不要订阅
 * 完整视口——平移每帧都会换 viewPort 对象（minX/minY 变），那会让全部
 * 订阅者重渲；这里订阅 viewport:change 并在通知侧短路，zoom 不变（纯平移）零重渲。
 */
export const useZoom = (): number => {
  const board = useContext(BoardContext);
  const zoomRef = useRef(1);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!board) return () => {};
      const wrapped = () => {
        const next = board.viewPort.zoom;
        if (next === zoomRef.current) return;
        zoomRef.current = next;
        listener();
      };
      board.on("viewport:change", wrapped);
      return () => {
        board.off("viewport:change", wrapped);
      };
    },
    [board]
  );
  const zoom = useSyncExternalStore(
    subscribe,
    () => (board ? board.viewPort.zoom : 1),
    () => 1
  );
  zoomRef.current = zoom;
  return zoom;
};

/**
 * 布尔型低缩放 LOD 订阅：仅在跨越 simplifiedRenderZoomThreshold 阈值时触发重渲，
 * 避免连续缩放和平移期间让数百个元素逐帧重渲。
 */
export const useIsLowZoom = (): boolean => {
  const board = useContext(BoardContext);
  const { simplifiedRenderZoomThreshold } = useContext(BoardStateContext);
  const isLowRef = useRef(board ? board.viewPort.zoom < simplifiedRenderZoomThreshold : false);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!board || simplifiedRenderZoomThreshold <= 0) return () => {};
      const wrapped = () => {
        const next = board.viewPort.zoom < simplifiedRenderZoomThreshold;
        if (next === isLowRef.current) return;
        isLowRef.current = next;
        listener();
      };
      board.on("viewport:change", wrapped);
      return () => {
        board.off("viewport:change", wrapped);
      };
    },
    [board, simplifiedRenderZoomThreshold]
  );

  const isLow = useSyncExternalStore(
    subscribe,
    () =>
      board && simplifiedRenderZoomThreshold > 0
        ? board.viewPort.zoom < simplifiedRenderZoomThreshold
        : false,
    () => false
  );
  isLowRef.current = isLow;
  return isLow;
};

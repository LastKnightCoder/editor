/** 临时工具按当前按键仲裁；已完成快照独立于工具和选框的生命周期。 */

import type { PageRef } from "@embedpdf/engine";
import type { InteractionCapability } from "@embedpdf/react/interaction";
import {
  SNAPSHOT_MAX_PIXELS,
  SNAPSHOT_TOOL,
  type RenderCapability,
  type Snapshot,
} from "@embedpdf/react/render";

export interface ReaderSnapshot extends Pick<Snapshot, "page" | "rect"> {
  pageIndex: number;
  blob: Promise<Blob>;
}

export function createReaderInteraction({
  interaction,
  render,
  pageIndexOf,
  rotationOf,
  onSnapshotChange,
  onHandChange,
  onSnapshotToolChange,
}: {
  interaction: InteractionCapability;
  render: RenderCapability;
  pageIndexOf: (page: PageRef) => number | undefined;
  rotationOf: (page: PageRef) => 0 | 90 | 180 | 270;
  onSnapshotChange: (snapshot: ReaderSnapshot | null) => void;
  onHandChange: (hand: boolean) => void;
  onSnapshotToolChange?: (active: boolean) => void;
}) {
  const held = { alt: false, space: false };
  let hand = false;
  let snapshotTool = false;
  let snapshot: ReaderSnapshot | null = null;
  const setSnapshot = (value: ReaderSnapshot | null) => {
    snapshot = value;
    onSnapshotChange(value);
  };
  const setHand = (next: boolean) => {
    if (hand === next) return;
    hand = next;
    onHandChange(hand);
  };
  const setSnapshotTool = (next: boolean) => {
    if (snapshotTool === next) return;
    snapshotTool = next;
    onSnapshotToolChange?.(snapshotTool);
  };
  const applyTool = () => {
    const tool = held.alt || snapshotTool ? SNAPSHOT_TOOL : held.space || hand ? "pan" : "pointer";
    if (interaction.getActiveToolId() !== tool) interaction.activateTool(tool);
  };

  return {
    hold: (key: keyof typeof held, down: boolean) => {
      if (down && !interaction.hasTool(key === "alt" ? SNAPSHOT_TOOL : "pan")) return;
      held[key] = down;
      applyTool();
    },
    toggleHand: () => {
      const next = !hand;
      setHand(next);
      if (next) setSnapshotTool(false);
      applyTool();
      return next;
    },
    toggleSnapshotTool: () => {
      if (!snapshotTool && !interaction.hasTool(SNAPSHOT_TOOL)) return false;
      const next = !snapshotTool;
      setSnapshotTool(next);
      if (next) setHand(false);
      applyTool();
      return next;
    },
    exitSnapshotTool: () => {
      if (!snapshotTool) return;
      setSnapshotTool(false);
      applyTool();
    },
    releaseHeld: () => {
      held.alt = false;
      held.space = false;
      applyTool();
    },
    clearSnapshot: () => setSnapshot(null),
    takeSnapshot: async () => {
      const taken = snapshot;
      if (!taken) return null;
      setSnapshot(null);
      return { pageIndex: taken.pageIndex, rect: taken.rect, blob: await taken.blob };
    },
    connect: () =>
      render.onSnapshotChanged(({ snapshot: captured }) => {
        if (!captured) return;
        const pageIndex = pageIndexOf(captured.page);
        if (pageIndex === undefined) return;
        const scale = Math.min(
          2,
          Math.sqrt(SNAPSHOT_MAX_PIXELS / (captured.rect.width * captured.rect.height))
        );
        const blob = render
          .renderPage(captured.page, {
            rect: captured.rect,
            scale,
            rotation: rotationOf(captured.page),
            format: "png",
          })
          .then(image => image.blob());
        void blob.catch(() => undefined);
        setSnapshot({ page: captured.page, rect: captured.rect, pageIndex, blob });
        render.clearSnapshot();
      }),
  };
}

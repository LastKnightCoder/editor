/**
 * 封面用的白板窗口：取成片里某一帧的整块白板（scenes.tsx 的 boardAt），摆成静止的窗口。
 */
import { AppWindow } from "../../../app-kit/AppWindow";
import { WhiteboardPage } from "../../../app-kit/pages/WhiteboardPage";
import { BoardCrumb } from "../../../app-kit/parts/WhiteboardPanels";
import { PromoBoard, type BoardView } from "../../../app-kit/whiteboard/PromoBoard";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import { WB } from "../../../mock/whiteboard";
import { layout } from "../shared/timeline.ts";
import { createScenes, PDF_FACE, type BoardSnapshot } from "./scenes";
import { WB_CHAPTERS, WB_ENDING_AT } from "./script.ts";

const snapshot: { boardAt?: BoardSnapshot } = {};
createScenes(layout(WB_CHAPTERS, WB_ENDING_AT), snapshot);

/** 白板纸面大小（窗口 1760×990 减去侧栏、标题栏与页面内边距） */
const CANVAS = { width: 1506, height: 924 };

export function WhiteboardCoverWindow({ frame, view, sketch }: { frame: number; view: BoardView; sketch: boolean }) {
  const content = snapshot.boardAt?.(frame);
  return (
    <AppWindow active="whiteboard" crumb={<BoardCrumb title={WB.title} shelfOpen={false} />} size={FEATURE_WINDOW}>
      <WhiteboardPage
        canvas={content ? <PromoBoard view={view} width={CANVAS.width} height={CANVAS.height} sketch={sketch} content={content} pdfFace={PDF_FACE} /> : null}
        tool="select"
        sketch={sketch}
        zoomText={`${Math.round(view.zoom * 100)}%`}
        extensions
      />
    </AppWindow>
  );
}

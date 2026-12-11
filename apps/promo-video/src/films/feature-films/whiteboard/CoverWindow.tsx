/**
 * B 站白板封面窗口：复用成品白板内容，支持「论文/视频/公式混排」与「手绘导图 + 流动架构」两扇高密度取景。
 */
import { AppWindow } from "../../../app-kit/AppWindow";
import { WhiteboardPage, type BoardSheetTab } from "../../../app-kit/pages/WhiteboardPage";
import { BoardCrumb } from "../../../app-kit/parts/WhiteboardPanels";
import { PromoBoard, type BoardView } from "../../../app-kit/whiteboard/PromoBoard";
import { FEATURE_WINDOW } from "../../../mock/videonote";
import { WB } from "../../../mock/whiteboard";
import { finishedBoardContent } from "./scenes";

const CANVAS = { width: 1666, height: 924 };
const CONTENT = finishedBoardContent();
const PAGES: BoardSheetTab[] = WB.pages.map((p, i) => ({ id: p.id, name: p.name, active: i === 0 }));

export function WhiteboardCoverWindow({ view, sketch }: { view: BoardView; sketch: boolean }) {
  return (
    <AppWindow active="whiteboard" collapsed crumb={<BoardCrumb title={WB.title} shelfOpen={false} />} size={FEATURE_WINDOW}>
      <WhiteboardPage
        canvas={<PromoBoard view={view} width={CANVAS.width} height={CANVAS.height} sketch={sketch} content={CONTENT} frame={42} />}
        tool="select"
        sketch={sketch}
        zoomText={`${Math.round(view.zoom * 100)}%`}
        extensions
        v2Toolbar
        pages={PAGES}
      />
    </AppWindow>
  );
}

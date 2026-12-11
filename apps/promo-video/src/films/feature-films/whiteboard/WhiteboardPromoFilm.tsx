/**
 * 白板宣传片 v2：单轨无缝延展 Cat Walk（database-promo-catwalk.mp3）+ 轻亮悬浮单行手绘花字 + 从容节奏。
 */
import { TRACKS } from "../../../brand/music";
import { Soundtrack } from "../../../kit/Soundtrack";
import { FeatureFrame } from "../shared/FeatureFrame";
import { layout, type Timeline } from "../shared/timeline.ts";
import { WB_CHAPTERS, WB_ENDING, WB_INTRO } from "./script.ts";
import { createScenes } from "./scenes";

const TIMELINE: Timeline = layout(WB_CHAPTERS);

export function WhiteboardPromoFilm() {
  // 在组件内按需生成 scenes，确保 Studio 热更新 scenes.tsx 时立即生效，不被模块顶层闭包锁死旧画面
  const scenes = createScenes(TIMELINE);
  return (
    <FeatureFrame
      film={{
        intro: WB_INTRO,
        ending: WB_ENDING,
        chapters: WB_CHAPTERS,
        scenes,
        sfx: "sfx/whiteboard-promo.mp3",
        textDrags: [],
      }}
      timeline={TIMELINE}
      music={<Soundtrack track={TRACKS.catWalkDbPromo} startAt={0} volume={1} fadeIn={0.3} fadeOut={2.2} />}
    />
  );
}

export const WHITEBOARD_PROMO_DURATION = TIMELINE.end;

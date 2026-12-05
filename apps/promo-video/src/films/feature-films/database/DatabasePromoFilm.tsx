/**
 * 数据库宣传片（单轨无缝 Cat Walk + 悬浮单行大花字）：
 * 使用在 44.1kHz 母带同相乐句处（corr=0.967）离线无缝延展的单轨音频 database-promo-catwalk.mp3，
 * 唯一一个 Audio 节点播满全片（145.7s），从物理上杜绝浏览器双 Audio 重叠、跳拍与提前断音。
 */
import { TRACKS } from "../../../brand/music";
import { Soundtrack } from "../../../kit/Soundtrack";
import { FeatureFrame } from "../shared/FeatureFrame";
import { layout, type Timeline } from "../shared/timeline.ts";
import { DB_CHAPTERS, DB_ENDING, DB_INTRO } from "./script.ts";
import { createScenes } from "./scenes";

const TIMELINE: Timeline = layout(DB_CHAPTERS);
const SCENES = createScenes(TIMELINE);

export function DatabasePromoFilm() {
  return (
    <FeatureFrame
      film={{
        intro: DB_INTRO,
        ending: DB_ENDING,
        chapters: DB_CHAPTERS,
        scenes: SCENES,
        sfx: "sfx/database-promo.mp3",
        textDrags: [],
      }}
      timeline={TIMELINE}
      music={<Soundtrack track={TRACKS.catWalkDbPromo} startAt={0} volume={1} fadeIn={0.3} fadeOut={2.2} />}
    />
  );
}

export const DATABASE_PROMO_DURATION = TIMELINE.end;

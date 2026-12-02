/**
 * 数据库宣传版：时间轴按配乐 Cat Walk 的小节排（script.ts），画面见 scenes.tsx。
 */
import { Sequence } from "remotion";
import { TRACKS } from "../../../brand/music";
import { Soundtrack } from "../../../kit/Soundtrack";
import { FeatureFrame } from "../shared/FeatureFrame";
import { layout, type Timeline } from "../shared/timeline.ts";
import { DB_BEATS, DB_CHAPTERS, DB_ENDING, DB_ENDING_AT, DB_INTRO, DB_INTRO_AT, DB_TAGS, DB_WINDOW_FROM } from "./script.ts";
import { createScenes } from "./scenes";

const TIMELINE: Timeline = layout(DB_CHAPTERS, DB_ENDING_AT);
const SCENES = createScenes(TIMELINE);
const { MUSIC_CLIPS } = DB_BEATS;

function PromoMusic() {
  return (
    <>
      {MUSIC_CLIPS.map((clip, i) => {
        const to = MUSIC_CLIPS[i + 1]?.from ?? TIMELINE.end;
        const last = i === MUSIC_CLIPS.length - 1;
        return (
          <Sequence key={clip.from} from={clip.from} durationInFrames={to - clip.from} layout="none">
            <Soundtrack track={TRACKS.catWalk} startAt={clip.startAt} volume={1} fadeIn={i === 0 ? 0.2 : 2 / 60} fadeOut={last ? 1.5 : 2 / 60} />
          </Sequence>
        );
      })}
    </>
  );
}

export function DatabasePromoFilm() {
  return (
    <FeatureFrame
      film={{
        intro: DB_INTRO,
        introAt: DB_INTRO_AT,
        windowFrom: DB_WINDOW_FROM,
        ending: DB_ENDING,
        chapters: DB_CHAPTERS,
        scenes: SCENES,
        sfx: "sfx/database-promo.mp3",
        tags: DB_TAGS,
        textDrags: [],
      }}
      timeline={TIMELINE}
      music={<PromoMusic />}
    />
  );
}

export const DATABASE_PROMO_DURATION = TIMELINE.end;

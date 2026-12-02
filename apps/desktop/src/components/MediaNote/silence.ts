/** 峰值每格 0.25 秒；低于阈值且连续 1.5 秒以上算停顿 */
export const PEAK_SECONDS = 0.25;
const SILENCE_LEVEL = 0.06;
const SILENCE_MIN_PEAKS = 6;

/** 停顿区间（秒）：峰值连续低于阈值的段落 */
export function silentRanges(peaks: number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let start = -1;
  peaks.forEach((peak, index) => {
    if (peak < SILENCE_LEVEL) {
      if (start < 0) start = index;
    } else if (start >= 0) {
      if (index - start >= SILENCE_MIN_PEAKS)
        ranges.push([start * PEAK_SECONDS, index * PEAK_SECONDS]);
      start = -1;
    }
  });
  return ranges;
}

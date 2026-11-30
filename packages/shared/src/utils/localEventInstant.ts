/** 浮动日程按本机墙上时间解释，不能把午夜后的分钟数当作实际经过时长。 */
export function localEventInstant(day: number, minute: number): number {
  const date = new Date(day);
  date.setHours(0, minute, 0, 0);
  return date.getTime();
}

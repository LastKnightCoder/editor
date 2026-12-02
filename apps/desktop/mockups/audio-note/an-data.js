/* 音频笔记样板间 · 演示数据（结构对齐视频笔记：音频 / 章节 / 转录段 / 笔记刻度） */

export const AUDIO = {
  title: "认知心理学 · 第 6 讲 工作记忆",
  source: "本机录音",
  dur: 3138, // 52:18
  now: 1104, // 18:24
};

export const fmt = s =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

export const CHAPTERS = [
  { t: 0, title: "课前：上节课的问题" },
  { t: 420, title: "短时记忆不是一个盒子" },
  { t: 960, title: "Baddeley 的多成分模型" },
  { t: 1680, title: "课堂提问：中央执行到底是谁" },
  { t: 2220, title: "工作记忆容量与学习" },
  { t: 2820, title: "布置作业" },
];

/* 说话人：转录自动区分，名字可改（默认「说话人 1 / 2」） */
export const SPEAKERS = {
  a: { name: "周老师", hue: "var(--accent-text)" },
  b: { name: "同学 · 前排", hue: "var(--info)" },
};

export const SEGMENTS = [
  {
    t: 966,
    sp: "a",
    ch: 2,
    text: "好，我们换个角度。1974 年 Baddeley 和 Hitch 提出，短时记忆其实是好几个部件在一起工作。",
  },
  { t: 981, sp: "a", ch: 2, text: "第一个叫语音环路，你在心里默念电话号码，用的就是它。" },
  { t: 994, sp: "a", ch: 2, text: "它大概只能撑两秒钟的内容，超过两秒不复述，就开始掉。" },
  {
    t: 1012,
    sp: "a",
    ch: 2,
    text: "第二个是视空间画板，负责图像和位置，比如你闭眼想自己家客厅的布局。",
  },
  { t: 1031, sp: "b", ch: 2, text: "老师，那一边听歌一边背单词，是不是就是两个都在抢语音环路？" },
  {
    t: 1040,
    sp: "a",
    ch: 2,
    text: "问得好，有歌词的歌确实会抢，纯音乐干扰就小得多，这个叫无关言语效应。",
  },
  {
    t: 1062,
    sp: "a",
    ch: 2,
    text: "第三个部件最关键，叫中央执行系统，它不存东西，只负责分配注意力。",
  },
  {
    t: 1081,
    sp: "a",
    ch: 2,
    text: "你可以把它想成一个调度员，决定此刻让语音环路干活，还是让画板干活。",
  },
  {
    t: 1104,
    sp: "a",
    ch: 2,
    text: "所以工作记忆的瓶颈，很多时候不在存储，而在这个调度员一次只能管一件事。",
  },
  {
    t: 1126,
    sp: "a",
    ch: 2,
    text: "2000 年他又补了第四个部件，情景缓冲器，把几路信息拼成一个完整的场景。",
  },
  { t: 1149, sp: "a", ch: 2, text: "这个我们下节课细讲，大家先记住前三个。" },
  { t: 1166, sp: "b", ch: 2, text: "那调度员的能力能练出来吗？" },
  { t: 1172, sp: "a", ch: 2, text: "这个争议很大，我们留到提问环节。" },
];
export const NOW_INDEX = 8;
export const QUOTED_INDEX = 2;

/* 笔记刻度：时间戳（空心）/ 摘录（实心）/ 书签（三角，⌘⇧B 一键打点，不写字） */
export const MARKS = [
  { t: 512, kind: "ts", label: "短时记忆 ≠ 一个容量固定的盒子" },
  { t: 994, kind: "quote", label: "语音环路只能撑两秒，不复述就掉" },
  { t: 1040, kind: "flag", label: "书签：无关言语效应（课后查文献）" },
  { t: 1104, kind: "ts", label: "瓶颈在调度，不在存储" },
  { t: 1820, kind: "flag", label: "书签" },
];

export const NOTES = [{ title: "课堂笔记" }, { title: "疑问" }];

export const TREE = [
  { t: "认知心理学", ic: "folder-open", folder: true },
  { t: "第 5 讲 注意", ic: "audio-lines", lv: 1 },
  { t: "第 6 讲 工作记忆", ic: "audio-lines", lv: 1, on: true },
  { t: "Baddeley 2000 论文", ic: "file-text", lv: 1 },
  { t: "期中复习提纲", ic: "file-text", lv: 1 },
  { t: "课程资料", ic: "folder", folder: true },
];

/* 波形峰值：样板里用确定性伪随机模拟解码结果；真实实现从音频解码出峰值，取不到就退成普通进度条 */
export function peaks(n, seed = 7) {
  let x = seed;
  const rnd = () => (x = (x * 9301 + 49297) % 233280) / 233280;
  return Array.from({ length: n }, (_, i) => {
    const speech = 0.45 + 0.35 * Math.sin(i / 9) * Math.sin(i / 23);
    const pause = rnd() < 0.06 ? 0.15 : 1;
    return Math.max(0.08, Math.min(1, (speech + rnd() * 0.4) * pause));
  });
}

/**
 * Notebook 宣传版的脚本：时间轴按配乐 Cat Walk 的小节排（整首不剪），
 * 章节切换卡小节线，关键动作（按下、落进目录、产物长出来）卡拍。分镜与小节表见 docs/Notebook宣传版-分镜.md。
 * 纯 TS：回放时间轴、音效导出都读它，不要引用 React 或 remotion。
 */
import { ASK, ASK_PPT, NB, PPT_EDIT, QUIZ } from "../../../mock/notebook.ts";
import { mark } from "../shared/run.ts";
import type { Card, Chapter, EndingAt, View } from "../shared/timeline.ts";
import { cameraPath, FULL } from "../shared/views.ts";
import { beatGrid, onBeat } from "../shared/beats.ts";

/** 这支片的节拍网格：配乐不剪，回落段的 16 小节留给 PPT、AI 编辑和播客 */
export const NB_BEATS = beatGrid();
const { bar, beat } = NB_BEATS;

/**
 * 机位（窗口 1760×990；侧栏 218、标题栏 46；纸面从 x≈234 起，目录 256 宽，对话停靠时 480 宽贴右）。
 * 特写里底部 120px 留给模块标签，要点的东西都在它上面。
 */
const V = {
  /** 列表页：标题栏「新建 Notebook」与第一行卡片 */
  list: { x: 1000, y: 360, zoom: 1.2 },
  /** 弹窗正中（新建、添加资料、生成设置） */
  dialog: { x: 880, y: 470, zoom: 1.45 },
  /** 弹窗上半（输入框、解析结果） */
  dialogNear: { x: 880, y: 430, zoom: 1.6 },
  /** 列表页第一张卡片：点进去时推近 */
  card: { x: 470, y: 250, zoom: 1.9 },
  /** 目录 + 居中对话的左半：看资料一份份落进来 */
  tree: { x: 640, y: 420, zoom: 1.35 },
  /** 居中对话：提问、工具行、回答 */
  chat: { x: 1060, y: 560, zoom: 1.3 },
  /** 打开资料后：目录、阅读区和右栏对话都在 */
  work: { x: 900, y: 500, zoom: 1.08 },
  /** 阅读区底部「基于这份资料」 */
  quick: { x: 760, y: 760, zoom: 1.45 },
  /** 阅读区正文（重点提炼、导图） */
  stage: { x: 760, y: 500, zoom: 1.25 },
  /** 右栏对话（停靠时） */
  dock: { x: 1380, y: 600, zoom: 1.3 },
  /** 测验窗口 */
  quiz: { x: 880, y: 500, zoom: 1.35 },
  /** 播客的生成设置（选项多，窗口高） */
  podDialog: { x: 880, y: 590, zoom: 1.0 },
  /** 阅读区上半：播客的播放卡与脚本 */
  podcast: { x: 760, y: 400, zoom: 1.35 },
} satisfies Record<string, View>;

/** 片头宣言：前奏第 5–6 小节在空舞台上，第 7 小节轻鼓进来时退场，列表窗口同时浮上来 */
export const NB_INTRO: Card = { text: "收藏了，就算学会了吗？", sub: "Tau · Notebook", accent: [7, 10] };
export const NB_INTRO_AT = { at: 6, out: bar(7) + 10 };
export const NB_WINDOW_FROM = bar(7) - 30;
export const NB_ENDING = { line: "免费下载，不用注册", url: "taunote.app" };
/** 片尾：第 55 小节停拍时收起，字标落在第 56 小节第一拍，片子停在第 60 小节 */
export const NB_ENDING_AT: EndingAt = { at: bar(56) - 30, length: bar(60) - bar(56) + 30 };

const CARDS: Record<string, Card> = {
  read: { text: "你的资料，它都读过。", sub: "先在资料里找，再回答", accent: [5, 7] },
  quiz: { text: "学没学会，测一下就知道。", sub: "出一套自测题，交卷看正确率", accent: [7, 9] },
};

/** 宣言入场早于停拍 8 帧（虚化先起），在第 to 小节第一拍散开 */
const cardSpan = (from: number, to: number) => ({ at: bar(from) - 8, cardLength: bar(to) - (bar(from) - 8) });

/** 底部模块标签：进场晚于段首半小节，退场早于段尾半小节 */
export const NB_TAGS = [
  { module: "Notebook", feature: "一个主题一个空间，先写下想搞懂什么", from: 7.5, to: 10.25 },
  { module: "添加资料", feature: "PDF、网页、视频、已有的笔记，放在一起", from: 11.5, to: 18.75 },
  { module: "提问", feature: "先在资料里找、读原文，再回答", from: 19.5, to: 22.75 },
  { module: "整理产物", feature: "基于一份资料生成重点、导图", from: 24.5, to: 29.75 },
  { module: "生成 PPT", feature: "聊完的内容，让 AI 直接做成一份 PPT", from: 30.5, to: 35.25 },
  { module: "AI 编辑", feature: "说一句要怎么改，AI 改写这一页", from: 35.75, to: 39.75 },
  { module: "播客", feature: "播客插件：把资料改写成一期双人对谈", from: 40.25, to: 44.5 },
  { module: "测验", feature: "出一套自测题，交卷看正确率", from: 47.5, to: 54.5 },
].map(tag => ({ module: tag.module, feature: tag.feature, at: bar(tag.from), out: bar(tag.to) }));

const shotsWith =
  (start: View, stops: (at: (name: string) => number) => [number, View][], move = 48) =>
  (timing: Parameters<NonNullable<Chapter["shots"]>>[0]) =>
    cameraPath(
      start,
      stops(name => mark(timing.replay, name)),
      move
    );

export const NB_CHAPTERS: Chapter[] = [
  /**
   * 轻鼓（第 7–10 小节）：列表页浮上来 →「新建 Notebook」→ 打名称、描述 → 第 9 小节第三拍「创建」→ 新卡片落进列表 →
   * 点进去：镜头推向卡片，Notebook 在推近里淡入，再拉开到目录
   */
  {
    id: "create",
    shots: shotsWith(
      V.list,
      at => [
        [at("create") + 4, V.dialog],
        [at("confirm") + 8, V.list],
        [at("enter") - 30, V.card],
        [at("enter") + 24, V.tree],
      ],
      44
    ),
    steps: [
      ...onBeat(beat(7 * 4 + 1), { click: "create", as: "create" }),
      { wait: 10 },
      { type: NB.title, input: "title" },
      { click: "create-desc", as: "focus:desc" },
      { type: NB.goal.slice(0, 8), input: "desc" },
      ...onBeat(beat(9 * 4 + 2), { click: "create-confirm", as: "confirm" }),
      ...onBeat(bar(10), { click: "created", as: "enter" }),
      { at: bar(10) + 20 },
    ],
  },
  /**
   * 轻鼓到爆发（第 10–18 小节）：「资料」旁的「+」→ 拖入《心流》.pdf → 网址 → 视频 → 笔记，每份一小节，结果停一拍再切下一种。
   * 弹窗关上时五份资料一起在目录里落定
   */
  {
    id: "add",
    at: bar(10) + 20,
    shots: shotsWith(
      V.tree,
      at => [
        [at("open") + 4, V.dialog],
        [at("tab:url") + 6, V.dialogNear],
        [at("clip") + 10, V.dialog],
        [at("parse") + 20, V.dialogNear],
        [at("video:add") + 10, V.dialog],
        [at("note:done") + 4, V.tree],
      ],
      40
    ),
    steps: [
      ...onBeat(beat(10 * 4 + 2), { click: "add-resource", as: "open" }),
      ...onBeat(bar(11), { drag: "pdf", as: "drop" }),
      ...onBeat(bar(12), { click: "tab:url", as: "tab:url" }),
      { keys: "⌘V", as: "paste:url", paste: { input: "url", text: NB.web.url } },
      ...onBeat(bar(13), { click: "clip", as: "clip" }),
      ...onBeat(bar(14), { click: "tab:video", as: "tab:video" }),
      { keys: "⌘V", as: "paste:video", paste: { input: "video", text: NB.video.url } },
      ...onBeat(bar(15), { click: "parse", as: "parse" }),
      { wait: 16 },
      { mark: "resolved" },
      ...onBeat(bar(16), { click: "add", as: "video:add" }),
      ...onBeat(beat(16 * 4 + 2), { click: "tab:note", as: "tab:note" }),
      ...onBeat(bar(17), { click: "pick", as: "pick" }),
      ...onBeat(beat(17 * 4 + 2), { click: "pick:0", as: "pick:0" }),
      ...onBeat(bar(18), { click: "pick:1", as: "pick:1" }),
      ...onBeat(beat(18 * 4 + 2), { click: "picker-add", as: "note:done" }),
      { at: beat(18 * 4 + 2) + 14 },
    ],
  },
  /**
   * 爆发后半（第 19–22 小节）：目录里视频还在转录，居中对话里提问 → 第 20 小节发送 → 工具行翻资料 → 第 21 小节起回答逐段流出，读完停在第 23 小节宣言前
   */
  {
    id: "ask",
    at: beat(18 * 4 + 2) + 14,
    shots: shotsWith(V.tree, at => [[at("type") + 30, V.chat]], 50),
    steps: [
      { mark: "type" },
      { type: ASK.prompt, input: "chat" },
      ...onBeat(bar(20), { click: "send", as: "send" }),
      { at: bar(20) + 16 },
      { mark: "tool:0" },
      { at: beat(21 * 4 + 1) },
      { mark: "answer" },
      { at: bar(23) - 8 },
    ],
  },
  /** 停一拍（第 23 小节）宣言 → 高潮后半（第 24–30 小节）：基于这份资料生成重点提炼、思维导图 → 点开看 */
  {
    id: "outputs",
    ...cardSpan(23, 24),
    card: CARDS.read,
    shots: shotsWith(
      V.work,
      at => [
        [at("open:flow") + 10, V.quick],
        [at("hl:open") + 4, V.dialog],
        [at("hl:start") + 4, V.quick],
        [at("mm:open") - 4, V.dialog],
        [at("mm:start") + 4, V.work],
        [at("open:hl") + 4, V.stage],
      ],
      36
    ),
    steps: [
      ...onBeat(beat(24 * 4 + 1), { click: "row:flow", as: "open:flow" }),
      ...onBeat(bar(25), { click: "quick:highlights", as: "hl:open" }),
      ...onBeat(beat(25 * 4 + 2), { click: "generate-start", as: "hl:start" }),
      ...onBeat(beat(26 * 4 + 2), { click: "quick:mindmap", as: "mm:open" }),
      ...onBeat(bar(27), { click: "generate-start", as: "mm:start" }),
      ...onBeat(bar(28), { click: "row:hl", as: "open:hl" }),
      ...onBeat(beat(28 * 4 + 3), { click: "row:mm", as: "open:mm" }),
      { at: bar(29) },
      { mark: "grow" },
      { at: bar(30) - 20 },
    ],
  },
  /**
   * 回落（第 30–35 小节）：右栏对话里让 AI 做一份 PPT → 产物卡「编排页面 N/6」一拍写一页 →「检查演示文稿」→ 第 33 小节第三拍「已生成」，第 34 小节打开，
   * 点两下幻灯片翻到第 3 页
   */
  {
    id: "ppt",
    at: bar(30) - 20,
    shots: shotsWith(
      V.stage,
      at => [
        [at("focus:chat") - 30, V.dock],
        [at("ppt:done") - 50, V.work],
        [at("open:ppt") + 6, V.stage],
      ],
      50
    ),
    steps: [
      ...onBeat(beat(30 * 4 + 1), { click: "chat-input", as: "focus:chat" }),
      { type: ASK_PPT.prompt, input: "chat2" },
      ...onBeat(beat(31 * 4 + 3), { click: "send", as: "send2" }),
      { at: beat(31 * 4 + 3) + 16 },
      { mark: "tool:gen" },
      { at: bar(32) },
      { mark: "card" },
      { at: beat(33 * 4 + 2) },
      { mark: "ppt:done" },
      ...onBeat(bar(34), { click: "product-open", as: "open:ppt" }),
      ...onBeat(beat(34 * 4 + 2), { click: "ppt-slide", as: "page:1" }),
      ...onBeat(bar(35), { click: "ppt-slide", as: "page:2" }),
      { at: bar(35) + 16 },
    ],
  },
  /** 回落（第 35–39 小节）：「AI 编辑」→ 写下「第 3 页加一个流程图」→「开始改写」→ 目录里这一行「改写中」→ 第 38 小节第三拍第 3 页原地换成新版本，流程图半拍画一格 */
  {
    id: "pptedit",
    at: bar(35) + 16,
    shots: shotsWith(
      V.stage,
      at => [
        [at("edit:open") + 4, V.dialog],
        [at("edit:start") + 6, V.work],
        [at("edit:done") - 40, V.stage],
      ],
      44
    ),
    steps: [
      ...onBeat(beat(35 * 4 + 2), { click: "ai-edit", as: "edit:open" }),
      { wait: 12 },
      { type: PPT_EDIT.prompt, input: "edit" },
      ...onBeat(bar(37), { click: "generate-start", as: "edit:start" }),
      { at: beat(38 * 4 + 2) },
      { mark: "edit:done" },
      { at: bar(40) - 40 },
    ],
  },
  /**
   * 回落（第 40–44 小节）：「产物」旁的「+」→ 插件提供的「播客」→ 形式点「双人对谈」→「开始生成」→ 写脚本、合成语音、合并 →
   * 第 43 小节播放卡浮上来，第 43 小节第三拍按下播放，波形随拍起伏，第 45 小节宣言进来
   */
  {
    id: "podcast",
    at: bar(40) - 40,
    shots: shotsWith(
      V.stage,
      at => [
        [at("menu") - 40, V.tree],
        [at("menu:podcast") + 4, V.podDialog],
        [at("pod:start") + 6, V.work],
        [at("pod:ready") - 40, V.podcast],
      ],
      46
    ),
    steps: [
      ...onBeat(bar(40), { click: "add-output", as: "menu" }),
      ...onBeat(beat(40 * 4 + 2), { click: "menu:podcast", as: "menu:podcast" }),
      ...onBeat(bar(41), { click: "format:duo", as: "format" }),
      ...onBeat(beat(41 * 4 + 2), { click: "generate-start", as: "pod:start" }),
      { at: bar(43) },
      { mark: "pod:ready" },
      ...onBeat(beat(43 * 4 + 2), { click: "podcast-play", as: "play" }),
      { at: bar(45) - 8 },
    ],
  },
  /** 回落末尾（第 45–46 小节）宣言 → 再爆发（第 47–49 小节）：「产物」旁的「+」→ 测验 →「开始生成」→ 题目半拍出一道，第 49 小节第四拍出满 10 道 */
  {
    id: "quizgen",
    ...cardSpan(45, 47),
    card: CARDS.quiz,
    shots: shotsWith(
      V.podcast,
      at => [
        [at("menu") - 40, V.tree],
        [at("menu:quiz") + 4, V.dialog],
        [at("quiz:start") + 6, V.stage],
      ],
      36
    ),
    steps: [
      ...onBeat(beat(47 * 4 + 1), { click: "add-output", as: "menu" }),
      ...onBeat(beat(47 * 4 + 3), { click: "menu:quiz", as: "menu:quiz" }),
      ...onBeat(beat(48 * 4 + 1), { click: "generate-start", as: "quiz:start" }),
      { at: beat(49 * 4 + 3) },
      { mark: "quiz:ready" },
      { at: beat(49 * 4 + 3) + 4 },
    ],
  },
  /** 再爆发（第 50–54 小节）：开始测验 → 第 1 题单选，提交看解析 → 快进到第 10 题填空 → 第 53 小节第四拍「完成测验」→ 成绩 */
  {
    id: "quiz",
    at: beat(49 * 4 + 3) + 4,
    shots: shotsWith(V.stage, at => [[at("start") + 6, V.quiz]], 40),
    steps: [
      // 每次点按至少隔两拍（光标移动 + 按下要 50 帧）
      ...onBeat(beat(50 * 4 + 1), { click: "start-quiz", as: "start" }),
      // 第 1 题：单选
      ...onBeat(beat(50 * 4 + 3), { click: "option:1", as: "q0:pick" }),
      ...onBeat(beat(51 * 4 + 1), { click: "quiz-primary", as: "q0:submit" }),
      // 快进到第 10 题：填空
      ...onBeat(beat(51 * 4 + 3), { click: "quiz-primary", as: "q0:next" }),
      ...onBeat(beat(52 * 4 + 1), { click: "cloze", as: "q1:focus" }),
      { type: QUIZ.questions[2].type === "cloze" ? QUIZ.questions[2].blank : "", input: "cloze" },
      ...onBeat(beat(53 * 4 + 1), { click: "quiz-primary", as: "q1:submit" }),
      ...onBeat(beat(53 * 4 + 3), { click: "quiz-primary", as: "finish" }),
      { mark: "result" },
      { at: bar(54) + 50 },
    ],
  },
  /** 停拍（第 55 小节）：关掉测验，镜头拉远看完整的 Notebook */
  {
    id: "outro",
    at: bar(54) + 50,
    shots: shotsWith(V.quiz, at => [[at("closed") + 4, FULL]], 50),
    steps: [...onBeat(bar(55) - 20, { click: "quiz-done", as: "closed" }), { at: bar(56) - 30 }],
  },
];

export const NB_GLYPHS = Object.values(CARDS)
  .map(card => card.text + (card.sub ?? ""))
  .concat(
    NB_TAGS.map(tag => tag.module + tag.feature),
    [NB_INTRO.text, NB_INTRO.sub ?? ""]
  )
  .join("");

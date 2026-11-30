/**
 * Notebook 宣传片的演示数据。例子取自官网文档 notebook.md「一个完整的例子」：「专注与深度工作」。
 * 网页、卡片标题与产品片 mock/deepwork.ts 一致；《心流》正文、回答、产物与测验题是按公开观点写的示意文字。
 * 纯 TS：回放脚本也读它。
 */
import type { ChatExchange } from "./videonote.ts";

export type NotebookSourceKind = "file" | "web" | "video" | "note" | "excerpt";
/** 目录行右侧的处理状态（statusConfig）；completed 不显示 */
export type SourceStatus = "pending" | "downloading" | "transcribing" | "converting" | "indexing" | "completed";
export type OutputKind = "outline" | "highlights" | "article" | "mindmap" | "ppt" | "report" | "quiz" | "note" | "podcast";

export type NotebookSource = { id: string; kind: NotebookSourceKind; title: string };
export type NotebookOutput = { id: string; kind: OutputKind; title: string };

export const NB = {
  title: "专注与深度工作",
  goal: "搞懂专注为什么难，以及有哪些可练习的方法",
  sources: {
    flow: { id: "flow", kind: "file", title: "心流.pdf" },
    web: { id: "web", kind: "web", title: "注意力为什么越来越稀缺" },
    video: { id: "video", kind: "video", title: "深度工作：在分心的世界里专注" },
    card1: { id: "card1", kind: "note", title: "先改环境，再谈专注" },
    card2: { id: "card2", kind: "note", title: "注意力残留" },
  } satisfies Record<string, NotebookSource>,
  web: { url: "https://sspai.com/post/attention" },
  video: {
    provider: "Bilibili",
    url: "https://www.bilibili.com/video/BV1xx411c7mD",
    variants: ["360P 流畅", "480P 清晰", "720P 高清", "1080P 高清 · 需登录"],
    selected: 2,
  },
  /** 「把笔记加入资料」列表 */
  pickerItems: [
    { title: "先改环境，再谈专注", kind: "卡片", excerpt: "把手机放到另一个房间，比提醒自己别看更管用。", time: "3 天前" },
    { title: "注意力残留", kind: "卡片", excerpt: "从任务 A 切到 B，一部分注意力还留在 A 上。", time: "上周" },
    { title: "番茄钟用了一个月", kind: "日记", time: "10 月 12 日" },
    { title: "深度工作读书笔记", kind: "文章", time: "9 月 28 日" },
    { title: "每周复盘模板", kind: "项目文档", time: "9 月 3 日" },
  ],
  /** 选择笔记里勾的两张卡片 */
  pickedNotes: ["先改环境，再谈专注", "注意力残留"],
};

/** 列表页里已有的 Notebook（新建之前）：标题、描述、资料数、上次看到、时间 */
export const NB_LIST = [
  { title: "写作的基本功", desc: "从结构、节奏到修改，练出能讲清楚事情的文字", count: 7, last: "金字塔原理 · 第二章", time: "昨天打开" },
  { title: "认知心理学入门", desc: "记忆、注意和决策是怎么工作的", count: 12, last: "工作记忆的容量", time: "3 天前打开" },
  { title: "个人理财", desc: "搞懂指数基金和资产配置", count: 5, last: "定投为什么有效", time: "上周打开" },
];

/** 《心流》打开后的转换文本（阅读区 MarkdownReader） */
export const FLOW_TEXT = {
  heading: "第三章　享受与生活品质",
  paragraphs: [
    "心流出现在挑战与能力恰好匹配的时候：任务太难让人焦虑，太容易让人厌倦，只有两者相当，人才会全神贯注，忘记时间的流逝。",
    "进入这种状态需要一段不被打断的时间。注意力是有限的资源，每一次分心都要从头积累，刚刚建立起来的专注很容易就散掉了。",
    "清晰的目标和即时的反馈让人知道自己做得怎样，于是不必分出心思去怀疑和评判，全部的注意力都能放在眼前这件事上。",
    "能经常进入心流的人，往往不是天赋更高，而是更懂得安排环境：减少干扰，给困难的工作留出完整的时间块。",
  ],
};

/** 中间对话里的那一问：先翻资料、读原文，再回答 */
export const ASK: ChatExchange = {
  prompt: "为什么被打断后，很难再专注？",
  tools: [
    { name: "list_project_resources", note: "5 份资料" },
    { name: "read_resource_content", note: "心流.pdf" },
    { name: "read_resource_content", note: "注意力为什么越来越稀缺" },
  ],
  answer: [
    "你的资料从三个角度解释了这件事：",
    "**专注要从头积累。**《心流》说，深度投入需要一段不被打断的时间，被打断后刚建立的专注就散了，得重新来过。",
    "**一部分注意力还留在上一件事上。**你的卡片「注意力残留」记过：切换任务时，心思不会立刻跟过来；网页里也提到，被打断后平均要二十多分钟才能回到原任务。",
    "**所以更有效的是改环境。**卡片「先改环境，再谈专注」的思路是把干扰移出视线，而不是靠意志力硬扛。",
  ],
};

/** 右栏对话里让 AI 生成大纲 */
export const ASK_OUTLINE: ChatExchange = {
  prompt: "把刚才讨论的整理成一份学习大纲",
  tools: [{ name: "vibe_learning_generate", note: "学习大纲" }],
  answer: ["已经开始在后台生成，完成后会出现在左侧的产物里。"],
};

/** 右栏对话里让 AI 做 PPT */
export const ASK_PPT: ChatExchange = {
  prompt: "把刚才聊的做成一份 PPT",
  tools: [{ name: "vibe_learning_generate", note: "PPT" }],
  answer: ["已经开始在后台生成，完成后会出现在左侧的产物里。"],
};

export type PptPage =
  | { layout: "cover"; title: string; sub: string }
  | { layout: "stat"; title: string; value: string; caption: string; note: string }
  | { layout: "columns"; title: string; items: { head: string; body: string }[] }
  | { layout: "flow"; title: string; steps: string[]; loop: string }
  | { layout: "list"; title: string; items: string[] };

/** 对话里生成的 PPT（极简中性风格，6 页）；edited 是 AI 编辑后的第 3 页 */
export const PPT = {
  title: "专注与深度工作 · PPT",
  style: "极简中性",
  pages: [
    { layout: "cover", title: "专注与深度工作", sub: "为什么专注这么难，又该怎么练" },
    { layout: "stat", title: "切换的代价", value: "20+", caption: "分钟", note: "被打断之后，平均要这么久才能回到原来的任务" },
    {
      layout: "columns",
      title: "进入心流的三个条件",
      items: [
        { head: "清晰的目标", body: "知道下一步要做什么" },
        { head: "即时的反馈", body: "随时知道做得怎样" },
        { head: "整块的时间", body: "不被打断地投入" },
      ],
    },
    { layout: "list", title: "先改环境，再谈专注", items: ["手机放到另一个房间", "关掉不必要的通知", "桌面上只留手头这件事"] },
    { layout: "list", title: "给困难的工作留整块时间", items: ["每天固定一段深度工作", "一次只做一件事", "做完再看消息"] },
    { layout: "list", title: "小结", items: ["切换有代价，残留会拖慢你", "心流要目标、反馈与时间", "从改环境开始练习"] },
  ] satisfies PptPage[],
  edited: { layout: "flow", title: "进入心流的三个条件", steps: ["定下清晰目标", "专注投入", "得到即时反馈", "调整难度"], loop: "挑战与能力相当时，进入心流" } satisfies PptPage,
};

/** 对已有 PPT 的修改要求（AI 编辑） */
export const PPT_EDIT = { prompt: "第 3 页加一个流程图", page: 2 };

/** 播客插件（tau-plugin-podcast）在 Notebook 里生成的一期：双人对谈，文案取自插件的 zh-CN 文案 */
export const PODCAST = {
  title: "专注这件事，为什么这么难",
  duration: 312,
  lines: 24,
  date: "11月30日",
  formats: [
    { key: "duo", title: "双人对谈", desc: "一问一答，轻松易懂" },
    { key: "panel", title: "圆桌讨论", desc: "三人各执一词，适合有争议的话题" },
    { key: "solo", title: "单人讲述", desc: "像有声书，一个人讲完" },
  ],
  /** 上次用过的圆桌三人；切到双人对谈留前两位 */
  speakers: [
    { name: "林舟", tone: 1, role: "主持", voice: "沉稳男声" },
    { name: "夏禾", tone: 2, role: "嘉宾", voice: "温柔女声" },
    { name: "陈默", tone: 3, role: "嘉宾", voice: "清亮男声" },
  ],
  minutes: 5,
  script: [
    { speaker: 0, start: 0, text: "你有没有这种感觉：刚进入状态，一条消息就把思路全打断了？" },
    { speaker: 1, start: 9, text: "太常见了。资料里有个说法叫「注意力残留」，切走之后，一部分心思还留在上一件事上。" },
    { speaker: 0, start: 21, text: "所以被打断一次，代价不只是那几秒？" },
    { speaker: 1, start: 27, text: "对，平均要二十多分钟才能回到原来的任务。比起硬扛，先把手机放远一点更管用。" },
  ],
};

/** 重点提炼（基于《心流》） */
export const HIGHLIGHTS = {
  title: "心流 · 重点提炼",
  sections: [
    { heading: "什么是心流", points: ["挑战与能力相当时出现的全神贯注", "忘记时间，行动与意识合一"] },
    { heading: "进入心流的条件", points: ["清晰的目标", "即时的反馈", "一段不被打断的时间"] },
    { heading: "可以练习的部分", points: ["主动调整任务难度", "减少环境里的干扰", "给困难的工作留整块时间"] },
  ],
};

/** 思维导图：根 + 三个分支，每支两到三个叶子 */
export const MINDMAP = {
  title: "专注与深度工作 · 思维导图",
  root: "专注",
  branches: [
    { text: "为什么难", children: ["注意力残留", "被打断要重新积累", "环境里的干扰"] },
    { text: "心流", children: ["挑战与能力匹配", "清晰目标与反馈"] },
    { text: "怎么练", children: ["先改环境", "整块时间", "单任务"] },
  ],
};

/** 学习大纲（对话里让 AI 生成） */
export const OUTLINE = {
  title: "专注与深度工作 · 学习大纲",
  steps: [
    { heading: "一、先认清代价", items: ["注意力残留：切换为什么这么贵", "被打断之后要多久才能回来"] },
    { heading: "二、理解心流", items: ["挑战与能力的匹配", "目标、反馈与不被打断的时间"] },
    { heading: "三、开始练习", items: ["先改环境：把干扰移出视线", "安排整块时间，一次只做一件事", "做完测验，找出还没掌握的部分"] },
  ],
};

export type QuizQuestion =
  | { type: "single"; prompt: string; options: string[]; answer: number; explanation: string }
  | { type: "boolean"; prompt: string; answer: boolean; explanation: string }
  | { type: "cloze"; before: string; blank: string; after: string; explanation: string };

/** 测验：共 10 题，宣传版演第 1 题（单选）和第 10 题（questions 的第 3 道填空），成绩 80 分 */
export const QUIZ = {
  title: "专注与深度工作 · 测验",
  total: 10,
  questions: [
    {
      type: "single",
      prompt: "按照《心流》的说法，什么时候最容易进入心流？",
      options: ["任务越简单越好", "挑战与能力相当", "同时做几件事", "有人在旁监督"],
      answer: 1,
      explanation: "太难让人焦虑，太容易让人厌倦，两者相当时人才会全神贯注。",
    },
    {
      type: "boolean",
      prompt: "从任务 A 切到任务 B 后，注意力会立刻全部转到 B 上。",
      answer: false,
      explanation: "一部分注意力会残留在 A 上，这就是「注意力残留」。",
    },
    {
      type: "cloze",
      before: "与其靠意志力抵抗打断，不如先",
      blank: "改变环境",
      after: "，把干扰移出视线。",
      explanation: "意志力会耗尽，环境不会。",
    },
    {
      type: "single",
      prompt: "想给困难的工作留出时间，哪种安排最合适？",
      options: ["每隔十分钟看一次消息", "整块时间，一次只做一件事", "边开会边处理", "等有灵感再做"],
      answer: 1,
      explanation: "专注要从头积累，整块不被打断的时间才容易进入状态。",
    },
  ] satisfies QuizQuestion[],
  result: { score: 80, correct: 8, duration: "3:42" },
  /** 生成过程里列出的 10 道题干：第 1 道和第 10 道是宣传版里作答的 */
  prompts: [] as string[],
};
const promptText = (q: QuizQuestion) => (q.type === "cloze" ? `${q.before}____${q.after}` : q.prompt);
QUIZ.prompts = [
  promptText(QUIZ.questions[0]),
  promptText(QUIZ.questions[1]),
  "注意力残留指的是什么？",
  "为什么完成小任务后再切换，残留会更少？",
  "心流需要哪三个条件？",
  "判断：清晰的反馈会分散注意力。",
  "被打断后，平均要多久才能回到原任务？",
  "「先改环境」具体可以怎么做？",
  promptText(QUIZ.questions[3]),
  promptText(QUIZ.questions[2]),
];

/** 渲染前预载的全部文案（字体子集） */
export const NOTEBOOK_GLYPHS = [
  NB.title,
  NB.goal,
  ...Object.values(NB.sources).map(s => s.title),
  NB.web.url,
  ...NB.pickerItems.flatMap(i => [i.title, i.kind, i.excerpt ?? "", i.time]),
  ...NB_LIST.flatMap(n => [n.title, n.desc, n.last, n.time]),
  NB.video.url,
  ...NB.video.variants,
  FLOW_TEXT.heading,
  ...FLOW_TEXT.paragraphs,
  ...[ASK, ASK_OUTLINE].flatMap(x => [x.prompt, ...x.answer, ...x.tools.map(t => t.note)]),
  HIGHLIGHTS.title,
  ...HIGHLIGHTS.sections.flatMap(s => [s.heading, ...s.points]),
  MINDMAP.title,
  MINDMAP.root,
  ...MINDMAP.branches.flatMap(b => [b.text, ...b.children]),
  OUTLINE.title,
  ...OUTLINE.steps.flatMap(s => [s.heading, ...s.items]),
  ...[ASK_PPT].flatMap(x => [x.prompt, ...x.answer, ...x.tools.map(t => t.note)]),
  PPT.title,
  PPT.style,
  JSON.stringify([PPT.pages, PPT.edited]),
  "0123456789/·",
  PPT_EDIT.prompt,
  PODCAST.title,
  ...PODCAST.speakers.flatMap(s => [s.name, s.role, s.voice]),
  ...PODCAST.formats.flatMap(f => [f.title, f.desc]),
  ...PODCAST.script.map(l => l.text),
  QUIZ.title,
  ...QUIZ.prompts,
  ...QUIZ.questions.flatMap(q => (q.type === "single" ? [q.prompt, ...q.options, q.explanation] : q.type === "boolean" ? [q.prompt, q.explanation] : [q.before, q.blank, q.after, q.explanation])),
].join("");

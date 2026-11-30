// 演示数据：全部为虚构内容，只用于评审布局与交互
const P = {
  card: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  article:
    '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"/><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"/>',
  doc: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  diary:
    '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>',
  todo: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/>',
  repeat:
    '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  sigma: '<path d="M18 7V4H6l6 8-6 8h12v-3"/>',
  rowdb: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  chevr: '<path d="m9 6 6 6-6 6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4.5M12 16h.01"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  refresh:
    '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  text: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
  num: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
  date: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18"/>',
  tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
  bool: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/>',
  calc: '<path d="M4 4h16v16H4z"/><path d="M8 8h8M8 12h2M14 12h2M8 16h2M14 16h2"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  flag: '<path d="M4 22V4M4 4h13l-2 4 2 4H4"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  signal: '<path d="M4 20v-4M10 20v-9M16 20V8M22 20V4"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  pencil: '<path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  focus:
    '<circle cx="12" cy="12" r="3"/><path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/>',
  promote: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  eyeoff:
    '<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.6 6.6C3.9 8.4 2 12 2 12s4 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/>',
};
const ic = (n, c = "") => `<svg class="i ${c}" viewBox="0 0 24 24">${P[n] || ""}</svg>`;

const KIND = {
  card: { icon: "card", label: "卡片" },
  article: { icon: "article", label: "文章" },
  document: { icon: "doc", label: "项目文档" },
  diary: { icon: "diary", label: "日记" },
  todo: { icon: "todo", label: "待办" },
  doctask: { icon: "todo", label: "正文任务" },
  occurrence: { icon: "repeat", label: "周期任务" },
  table: { icon: "rowdb", label: "数据库行" },
  none: { icon: "sigma", label: "汇总" },
};

// 查询列（全部只读）：主列 + 计算列
const COLUMNS = [
  { key: "title", title: "标题", type: "text" },
  { key: "kind", title: "类型", type: "text" },
  { key: "tags", title: "标签", type: "tags" },
  { key: "words", title: "字数", type: "num", calc: true },
  { key: "updated", title: "更新于", type: "date" },
  { key: "source", title: "来源", type: "link" },
];

const para = t => ({ p: t });
const LONG = Array.from({ length: 9 }, (_, i) =>
  para(
    [
      "注意力不是一种可以被储存的资源，它更像一条河流，只在被使用的时刻存在。",
      "当我们说「我没有时间读书」，往往真正缺少的是一段不被打断的注意力。",
      "作者把深度工作拆成四种节奏：修道院式、双峰式、节奏式与新闻记者式。",
      "我更适合节奏式：每天早上固定九十分钟，不看消息，只写一件事。",
    ][i % 4] +
      " 演示段落 " +
      (i + 1) +
      "，用于观察长文滚动时字段栏与头部是否保持稳定。"
  )
);

const ROWS = [
  {
    id: "r1",
    kind: "card",
    title: "深度工作的四种节奏",
    tags: ["读书", "专注"],
    words: 486,
    updated: "3 天前",
    source: "《深度工作》读书卡",
    target: "content",
    body: [
      para("修道院式、双峰式、节奏式、新闻记者式——区别在于把整块时间放在哪里。"),
      para("我更适合节奏式：每天早上固定九十分钟，不看消息，只写一件事。"),
      { q: "专注是一种可以训练的能力，而不是天赋。" },
    ],
    extra: { 评分: "★★★★☆", 书名: "深度工作", 作者: "卡尔·纽波特", 读完: "是" },
  },
  {
    id: "r2",
    kind: "article",
    title:
      "从查询到笔记：把实时视图当作写作的起点，而不是终点——一篇很长很长的标题用来观察换行与面包屑截断",
    tags: ["写作", "方法", "工具"],
    words: 5120,
    updated: "昨天",
    source: "写作方法札记",
    target: "content",
    body: LONG,
    extra: {
      状态: "草稿",
      系列: "工具与方法",
      阅读分钟: "17",
      引用数: "12",
      发布日期: "",
      封面: "",
      副标题: "",
      摘要: "",
      评论数: "0",
      外链: "",
    },
  },
  {
    id: "r3",
    kind: "document",
    title: "第 3 章 · 采访提纲",
    tags: ["项目"],
    words: 0,
    updated: "刚刚",
    source: "纪录片《河流》",
    target: "content",
    body: [],
    extra: { 项目: "纪录片《河流》", 目录: "第三部分" },
  },
  {
    id: "r4",
    kind: "diary",
    title: "11 月 27 日 周五",
    tags: ["日常"],
    words: 312,
    updated: "2 天前",
    source: "日记",
    target: "content",
    diary: "entry",
    segments: [
      { time: "08:12", body: [para("早起跑了五公里，河边起雾，路灯还没灭。")] },
      {
        time: "13:40",
        body: [
          para("午饭后读完《深度工作》第二部分，摘了三张卡。"),
          para("下午的会议又拖了四十分钟。"),
        ],
      },
      { time: "22:05", body: [para("今天最满意的是早上那九十分钟，没有被打断。")] },
    ],
    extra: { 天气: "雾", 心情: "平静" },
  },
  {
    id: "r5",
    kind: "diary",
    title: "11 月 28 日 · 午后那段",
    tags: ["日常"],
    words: 96,
    updated: "昨天",
    source: "日记",
    target: "content",
    diary: "segment",
    segmentIndex: 1,
    segmentTotal: 3,
    segments: [
      { time: "14:20", body: [para("在咖啡馆写完了采访提纲的前半部分，窗外有人在遛三只狗。")] },
    ],
    extra: { 天气: "晴", 心情: "愉快" },
  },
  {
    id: "r6",
    kind: "todo",
    title: "整理采访录音并标注时间码",
    tags: ["项目"],
    words: null,
    updated: "今天",
    source: "收集箱",
    target: "task",
    task: {
      type: "todo",
      group: "纪录片《河流》",
      groupColor: "var(--tag-2)",
      priority: "高",
      due: "12 月 2 日 周三",
      reminder: "提前 1 小时",
      subtasks: [
        { t: "导出三段录音", done: true },
        { t: "按段落标时间码", done: false },
      ],
      desc: "录音在共享盘「河流/采访」，优先处理第二位受访者。",
    },
  },
  {
    id: "r7",
    kind: "doctask",
    title: "确认第三部分的拍摄许可",
    tags: ["项目"],
    words: null,
    updated: "今天",
    source: "第 3 章 · 采访提纲",
    target: "task",
    task: {
      type: "doc",
      group: "纪录片《河流》",
      groupColor: "var(--tag-2)",
      due: "12 月 5 日 周六",
      reminder: "无提醒",
      context: [
        { t: "联系场地方", done: true, depth: 0 },
        { t: "确认第三部分的拍摄许可", done: false, depth: 0, cur: true },
        { t: "准备备用机位", done: false, depth: 1 },
      ],
    },
  },
  {
    id: "r8",
    kind: "occurrence",
    title: "晨间写作 90 分钟",
    tags: ["习惯"],
    words: null,
    updated: "今天",
    source: "习惯",
    target: "task",
    task: {
      type: "recurring",
      group: "习惯",
      groupColor: "var(--tag-1)",
      occurrence: "11 月 29 日 周日",
      rule: "每天 · 07:00",
      streak: 12,
      reminder: "07:00",
    },
  },
  {
    id: "r9",
    kind: "table",
    title: "索尼 A7C 二代",
    tags: ["器材"],
    words: null,
    updated: "上周",
    source: "器材清单",
    target: "content",
    body: [para("租期到 12 月 10 日，记得归还前清理存储卡。")],
    extra: { 价格: "¥ 12,999", 状态: "租用中" },
  },
  {
    id: "r10",
    kind: "none",
    title: "读书 · 本月合计",
    tags: [],
    words: 2380,
    updated: "",
    source: "",
    target: null,
    extra: { 条数: "14", 平均字数: "170", 最长: "深度工作的四种节奏" },
  },
];

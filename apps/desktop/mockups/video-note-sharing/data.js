/* 视频笔记共用正文 · 样板间数据（演示用，非真实数据） */

export const fmt = s =>
  `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/* 来源视频：kind 决定可能出现的不可用原因；dot 是多视频文档里区分来源的小圆点颜色 */
export const VIDEOS = {
  v1: {
    title: "3Blue1Brown｜反向传播到底在做什么",
    kind: "B 站",
    icon: "tv",
    dur: 1153,
    dot: "var(--accent-text)",
    place: "项目 · 深度学习入门",
    url: "bilibili.com/video/BV16x411V7Qg",
  },
  v2: {
    title: "CS231n 第 4 讲 · 神经网络与反向传播",
    kind: "本地文件",
    icon: "hard-drive",
    dur: 4380,
    dot: "var(--info)",
    place: "白板 · 课程地图",
    file: "lecture-04.mp4",
  },
  v3: {
    title: "Karpathy｜micrograd 从零实现",
    kind: "网络视频",
    icon: "globe",
    dur: 8640,
    dot: "var(--tag-3)",
    place: "项目 · 深度学习入门",
    size: "约 320 MB",
  },
};

/* 文章正文里的视频引用，按文档顺序；preview 表示插入时带了预览图 */
export const REFS = [
  { id: "r1", v: "v1", t: 268, ctx: "梯度下降就是沿着负梯度方向走", preview: true },
  { id: "r2", v: "v1", t: 462, ctx: "让一个神经元变亮，只有三条路", preview: true },
  { id: "r3", v: "v1", t: 504, ctx: "把所有输出神经元的期望加在一起" },
  { id: "s1", v: "v1", t: 772, ctx: "截图 · 链式法则三项相乘", shot: true },
  { id: "r4", v: "v2", t: 1830, ctx: "计算图上，局部梯度沿路径相乘" },
  { id: "r5", v: "v3", t: 3125, ctx: "backward() 先做拓扑排序" },
  { id: "r6", v: null, t: 190, ctx: "早期笔记里的时间戳", legacy: true },
  { id: "q1", v: "v1", t: 905, ctx: "σ′(z) 为什么会让梯度消失", note: 1 },
];
export const refById = id => REFS.find(r => r.id === id);

/* 右栏画面位置的不可用状态。v：演示时出问题的来源；acts：[动作, 文案, 主按钮] */
export const STATES = {
  ok: { label: "正常" },
  loading: {
    label: "加载中",
    v: "v1",
    icon: "loader",
    spin: true,
    title: "正在载入 B 站视频…",
    desc: "由「B 站」插件解析播放地址",
    acts: [],
  },
  local: {
    label: "本地文件找不到",
    v: "v2",
    icon: "file-question",
    dim: true,
    line: "找不到视频文件",
    title: "找不到视频文件「lecture-04.mp4」",
    desc: "文件可能被移动、改名或删除。截图和笔记不受影响。",
    acts: [["relink", "重新选择文件…", true]],
  },
  cache: {
    label: "缓存已清理",
    v: "v3",
    icon: "hard-drive-download",
    line: "需要下载才能播放",
    title: "视频缓存已清理",
    desc: "重新下载约 320 MB 后可以离线播放。打开文档不会自动下载。",
    acts: [
      ["download", "下载并播放", true],
      ["stream", "在线播放"],
    ],
  },
  offline: {
    label: "离线",
    v: "v1",
    icon: "wifi-off",
    title: "当前离线",
    desc: "在线视频暂时无法播放，联网后重试。截图和文字照常可用。",
    acts: [["retry", "重试", true]],
  },
  netfail: {
    label: "请求失败",
    v: "v1",
    icon: "circle-alert",
    title: "加载失败：连接超时",
    desc: "bilibili.com 15 秒内没有响应。",
    acts: [["retry", "重试", true]],
  },
  pluginOff: {
    label: "插件未启用",
    v: "v1",
    icon: "puzzle",
    dim: true,
    line: "需要启用「B 站」插件",
    title: "需要启用「B 站」插件才能播放",
    desc: "启用后会自动重新载入，不用回到这里。",
    acts: [["plugins", "前往插件中心", true]],
  },
  pluginErr: {
    label: "插件取源失败",
    v: "v1",
    icon: "puzzle",
    title: "「B 站」插件无法解析这个视频",
    desc: "插件返回：登录已失效，请在插件设置中重新登录。",
    acts: [
      ["retry", "重试", true],
      ["plugins", "前往插件设置"],
    ],
  },
  deleted: {
    label: "来源已删除",
    v: "v1",
    icon: "archive-x",
    dim: true,
    line: "来源视频已删除",
    title: "来源视频已删除",
    desc: "文字、时间和截图都保留在文档里，但不能再播放。",
    acts: [["origin", "访问原链接", true]],
  },
  shot: { label: "截图文件缺失", body: true },
  unlinked: { label: "未关联来源（旧数据）", body: true },
};

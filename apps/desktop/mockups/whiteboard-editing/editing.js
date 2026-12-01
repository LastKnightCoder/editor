// 白板通用编辑设计稿：旋转翻转、组合、锁定、创建副本、样式复制、对齐与等间距吸附、统一菜单、工具快捷键。
const P = d => `<path d="${d}"/>`;
const R = (x, y, w, h, r = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const C = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const ICONS = {
  pointer: P(
    "M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.13 1.58a2 2 0 0 0-1.43 1.43l-1.58 6.13a.5.5 0 0 1-.95.06z"
  ),
  hand: P(
    "M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-6-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"
  ),
  type: P("M4 7V4h16v3M9 20h6M12 4v16"),
  square: R(3, 3, 18, 18),
  circle: C(12, 12, 9),
  arrow: P("M5 19 19 5M9 5h10v10"),
  frame: P("M22 6H2M22 18H2M6 2v20M18 2v20"),
  pen: P("M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"),
  mind:
    C(12, 5, 2) + C(6, 19, 2) + C(18, 19, 2) + P("M12 7v4M6 17v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"),
  rotate: P("M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5"),
  lock: R(3, 11, 18, 11) + P("M7 11V7a5 5 0 0 1 10 0v4"),
  unlock: R(3, 11, 18, 11) + P("M7 11V7a5 5 0 0 1 9.9-1"),
  more: C(5, 12, 1) + C(12, 12, 1) + C(19, 12, 1),
  group:
    P(
      "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"
    ) +
    R(7, 7, 7, 5, 1) +
    R(10, 12, 7, 5, 1),
  ungroup: R(5, 4, 7, 5, 1) + R(12, 15, 7, 5, 1),
  alignLeft: P("M3 2v20") + R(7, 4, 14, 6) + R(7, 14, 8, 6),
  alignHCenter: P("M12 2v20") + R(5, 4, 14, 6) + R(7, 14, 10, 6),
  alignRight: P("M21 2v20") + R(3, 4, 14, 6) + R(9, 14, 8, 6),
  alignTop: P("M2 3h20") + R(4, 7, 6, 14) + R(14, 7, 6, 8),
  alignVCenter: P("M2 12h20") + R(4, 5, 6, 14) + R(14, 7, 6, 10),
  alignBottom: P("M2 21h20") + R(4, 3, 6, 14) + R(14, 9, 6, 8),
  distH: P("M3 3v18M21 3v18") + R(9, 7, 6, 10, 1),
  distV: P("M3 3h18M3 21h18") + R(7, 9, 10, 6, 1),
  matchW: P("M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"),
  matchH: P("M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4"),
  flipH: P(
    "M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3M12 20v2M12 14v2M12 8v2M12 2v2"
  ),
  flipV: P(
    "M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3M4 12H2M10 12H8M16 12h-2M22 12h-2"
  ),
  copy: R(8, 8, 14, 14) + P("M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"),
  cut: C(6, 6, 3) + C(6, 18, 3) + P("M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"),
  paste:
    R(8, 2, 8, 4, 1) +
    P("M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"),
  duplicate:
    R(8, 8, 14, 14) + P("M15 12v6M12 15h6M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"),
  brush: P(
    "M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3ZM9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7"
  ),
  layers: P("m12 2 10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5"),
  image: R(3, 3, 18, 18) + C(9, 9, 2) + P("m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"),
  trash: P("M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"),
  line: P("M3 12h4M10 12h4M17 12h4"),
  up: P("M12 19V5M5 12l7-7 7 7"),
  down: P("M12 5v14M19 12l-7 7-7-7"),
  top: P("M5 3h14M12 21V8M6 14l6-6 6 6"),
  bottom: P("M5 21h14M12 3v13M6 10l6 6 6-6"),
};
const icon = name =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
const $ = id => document.getElementById(id);
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = IS_MAC ? "⌘" : "Ctrl+";
const ALT = IS_MAC ? "⌥" : "Alt+";
const kbd = s => s.replace(/⌘/g, MOD).replace(/⌥/g, ALT);
const uid = () => Math.random().toString(36).slice(2, 9);
// ───────── 数据 ─────────
const COLORS = { blue: "蓝", green: "绿", amber: "琥珀色", rose: "玫红" };
const TRI = "50,0 100,100 0,100";
const ARROWISH = "0,20 70,20 70,0 100,50 70,100 70,80 0,80";
const shape = (type, x, y, w, h, label, extra = {}) => ({
  id: uid(),
  type,
  x,
  y,
  w,
  h,
  label,
  rot: 0,
  flipX: false,
  flipY: false,
  color: "blue",
  sw: 1.5,
  ls: "solid",
  groupId: null,
  locked: false,
  ...extra,
});
const SCENES = [
  {
    key: "rotate",
    name: "旋转与翻转",
    brief:
      "拖选中框上方的<b>圆形手柄</b>旋转，按住 <kbd>⇧</kbd> 按 15° 吸附；<kbd>⇧H</kbd> / <kbd>⇧V</kbd> 翻转。框选两个后可以一起转。",
    build: () => [
      shape("poly", 220, 150, 170, 110, "下一步", { points: ARROWISH, color: "amber" }),
      shape("poly", 480, 140, 130, 120, "风险", { points: TRI, color: "rose" }),
      shape("rect", 700, 160, 150, 90, "复盘", { color: "green", rot: -8 }),
    ],
    select: [0],
  },
  {
    key: "group",
    name: "组合",
    brief:
      "左边两块已组合：点任一块会选中整组，<b>双击</b>进入组选单个。框选后 <kbd>⌘G</kbd> 组合，<kbd>⌘⇧G</kbd> 取消组合。",
    build: () => {
      const g = uid();
      return [
        shape("rect", 200, 150, 160, 90, "目标", { groupId: g }),
        shape("text", 200, 250, 160, 36, "本季度上线", { groupId: g, color: "blue" }),
        shape("ellipse", 480, 150, 130, 130, "用户", { color: "green" }),
        shape("rect", 680, 170, 150, 90, "渠道", { color: "amber" }),
      ];
    },
    select: [],
  },
  {
    key: "lock",
    name: "锁定",
    brief:
      "灰色底板已<b>锁定</b>：在它上面按下拖动是框选，不会把它拖走；点它只能解锁或复制。<kbd>⌘⇧L</kbd> 锁定 / 解锁。",
    build: () => [
      shape("rect", 160, 110, 700, 300, "", { color: "amber", ls: "dashed", locked: true }),
      shape("rect", 220, 170, 150, 80, "调研", { color: "blue" }),
      shape("rect", 430, 170, 150, 80, "设计", { color: "green" }),
      shape("ellipse", 640, 260, 120, 120, "上线", { color: "rose" }),
    ],
    select: [],
  },
  {
    key: "duplicate",
    name: "创建副本",
    brief:
      "<kbd>⌘D</kbd> 复制一份；把副本挪开再按 <kbd>⌘D</kbd>，会按同样的距离继续排。按住 <kbd>⌥</kbd> 再拖动，直接拖出副本。",
    build: () => [shape("rect", 220, 170, 130, 80, "第 1 周", { color: "green" })],
    select: [0],
  },
  {
    key: "style",
    name: "复制样式",
    brief:
      "选中琥珀色粗虚线框按 <kbd>⌘⌥C</kbd>，再选别的元素按 <kbd>⌘⌥V</kbd>。跨类型只粘贴颜色、线型、粗细。",
    build: () => [
      shape("rect", 200, 160, 150, 90, "样板", { color: "amber", sw: 3, ls: "dashed" }),
      shape("ellipse", 430, 150, 120, 120, "圆", { color: "blue" }),
      shape("poly", 620, 150, 140, 120, "三角", { points: TRI, color: "green" }),
      shape("text", 820, 190, 120, 40, "一段文字", { color: "rose" }),
    ],
    select: [0],
  },
  {
    key: "align",
    name: "对齐与间距",
    brief:
      "把右下的「整理」拖到上面一排附近，会吸附到<b>等间距</b>并标出距离；拖动中按住 <kbd>⌘</kbd> 临时关闭吸附。框选后点「排列」对齐、匹配宽高。",
    build: () => [
      shape("rect", 160, 140, 130, 80, "收集", { color: "blue" }),
      shape("rect", 340, 140, 130, 80, "筛选", { color: "green" }),
      shape("rect", 520, 140, 130, 80, "归类", { color: "amber" }),
      shape("rect", 640, 330, 110, 110, "整理", { color: "rose" }),
      shape("ellipse", 260, 320, 90, 90, "输入", { color: "green" }),
    ],
    select: [],
  },
  {
    key: "menu",
    name: "统一菜单",
    brief: "右键元素或点浮动条最右的「⋯」：所有元素都是同一套分区和顺序，不可用的项写明原因。",
    build: () => [
      shape("rect", 240, 170, 150, 90, "形状", { color: "blue" }),
      shape("text", 480, 190, 140, 40, "文本", { color: "green" }),
      shape("ellipse", 700, 160, 120, 120, "已锁定", { color: "amber", locked: true }),
    ],
    select: [0],
  },
  {
    key: "keys",
    name: "工具快捷键",
    brief:
      "<kbd>V</kbd> <kbd>H</kbd> <kbd>T</kbd> <kbd>R</kbd> <kbd>O</kbd> <kbd>A</kbd> <kbd>F</kbd> <kbd>P</kbd> <kbd>M</kbd> 切换工具；选 R / O / T 后点画布放下。按住<b>空格</b>临时变抓手，松开回到原工具。",
    build: () => [shape("rect", 300, 180, 150, 90, "试试按 R", { color: "blue" })],
    select: [],
    keys: true,
  },
];

const state = {
  els: [],
  sel: [],
  enteredGroup: null,
  view: { x: 0, y: 0 },
  tool: "select",
  spaceHand: false,
  styleClip: null,
  clip: null,
  lastDup: null,
  undo: [],
  redo: [],
  gesture: null,
  menuOpen: null,
};
const byId = id => state.els.find(e => e.id === id);
const selected = () => state.sel.map(byId).filter(Boolean);
// ───────── 几何 ─────────
const rad = d => (d * Math.PI) / 180;
const norm = d => ((Math.round(d) % 360) + 360) % 360;
const center = e => ({ x: e.x + e.w / 2, y: e.y + e.h / 2 });
const rotateAround = (p, c, deg) => {
  const a = rad(deg),
    dx = p.x - c.x,
    dy = p.y - c.y;
  return {
    x: c.x + dx * Math.cos(a) - dy * Math.sin(a),
    y: c.y + dx * Math.sin(a) + dy * Math.cos(a),
  };
};
// 吸附与对齐按旋转后的外接矩形算
const bounds = e => {
  const c = center(e);
  const pts = [
    [e.x, e.y],
    [e.x + e.w, e.y],
    [e.x + e.w, e.y + e.h],
    [e.x, e.y + e.h],
  ].map(([x, y]) => rotateAround({ x, y }, c, e.rot));
  const xs = pts.map(p => p.x),
    ys = pts.map(p => p.y);
  const l = Math.min(...xs),
    t = Math.min(...ys),
    r = Math.max(...xs),
    b = Math.max(...ys);
  return { l, t, r, b, w: r - l, h: b - t, cx: (l + r) / 2, cy: (t + b) / 2 };
};
const union = list => {
  const bs = list.map(bounds);
  const l = Math.min(...bs.map(b => b.l)),
    t = Math.min(...bs.map(b => b.t));
  const r = Math.max(...bs.map(b => b.r)),
    b = Math.max(...bs.map(b => b.b));
  return { l, t, r, b, w: r - l, h: b - t, cx: (l + r) / 2, cy: (t + b) / 2 };
};
const moveCenterTo = (e, c) => {
  e.x = c.x - e.w / 2;
  e.y = c.y - e.h / 2;
};

// ───────── 历史 ─────────
const snapshot = () => JSON.stringify({ els: state.els, sel: state.sel });
const commit = () => {
  state.undo.push(snapshot());
  if (state.undo.length > 100) state.undo.shift();
  state.redo = [];
};
const restore = raw => {
  const s = JSON.parse(raw);
  state.els = s.els;
  state.sel = s.sel.filter(id => s.els.some(e => e.id === id));
};
const undo = () => {
  if (!state.undo.length) return;
  state.redo.push(snapshot());
  restore(state.undo.pop());
  render();
};
const redo = () => {
  if (!state.redo.length) return;
  state.undo.push(snapshot());
  restore(state.redo.pop());
  render();
};

// ───────── 选择语义：点组内元素选整组，进入组后选单个 ─────────
const groupMembers = gid => state.els.filter(e => e.groupId === gid);
const targetsOf = e =>
  e.groupId && state.enteredGroup !== e.groupId ? groupMembers(e.groupId) : [e];
const setSel = list => {
  state.sel = list.map(e => e.id);
};
const editable = () => selected().filter(e => !e.locked);
const allLocked = () => state.sel.length > 0 && selected().every(e => e.locked);
// 选区正好是一整个组时返回组 id
const wholeGroup = () => {
  const list = selected();
  const gid = list[0]?.groupId;
  if (!gid || !list.every(e => e.groupId === gid)) return null;
  return groupMembers(gid).length === list.length ? gid : null;
};

// ───────── 动作 ─────────
const clone = (list, dx, dy) => {
  const groupMap = new Map();
  return list.map(e => {
    const gid = e.groupId
      ? (groupMap.get(e.groupId) ?? groupMap.set(e.groupId, uid()).get(e.groupId))
      : null;
    return { ...e, id: uid(), x: e.x + dx, y: e.y + dy, groupId: gid, locked: false };
  });
};
const insertCopies = copies => {
  state.els.push(...copies);
  setSel(copies);
};
const actions = {
  duplicate() {
    const src = selected();
    if (!src.length) return;
    // 副本被挪动后再按 ⌘D，沿用这次的位移
    const last = state.lastDup;
    let dx = 16,
      dy = 16;
    if (last && last.copies.join() === state.sel.join()) {
      const a = byId(last.sources[0]),
        b = byId(last.copies[0]);
      if (a && b) {
        dx = b.x - a.x;
        dy = b.y - a.y;
      }
    }
    commit();
    const copies = clone(src, dx, dy);
    insertCopies(copies);
    state.lastDup = { sources: src.map(e => e.id), copies: copies.map(e => e.id) };
    toast(`已创建副本，再按 ${kbd("⌘D")} 继续`);
  },
  group() {
    if (state.sel.length < 2) return;
    commit();
    const gid = uid();
    selected().forEach(e => {
      e.groupId = gid;
    });
    state.enteredGroup = null;
    toast("已组合");
  },
  ungroup() {
    const list = selected().filter(e => e.groupId);
    if (!list.length) return;
    commit();
    list.forEach(e => {
      e.groupId = null;
    });
    state.enteredGroup = null;
    toast("已取消组合");
  },
  toggleLock() {
    if (!state.sel.length) return;
    commit();
    const lock = !allLocked();
    selected().forEach(e => {
      e.locked = lock;
    });
    toast(lock ? `已锁定，${kbd("⌘⇧L")} 解锁` : "已解锁");
  },
  copyStyle() {
    const e = selected()[0];
    if (!e) return;
    state.styleClip = { type: e.type, color: e.color, sw: e.sw, ls: e.ls };
    toast("已复制样式");
  },
  pasteStyle() {
    const clip = state.styleClip,
      list = editable();
    if (!clip || !list.length) return;
    commit();
    list.forEach(e => {
      e.color = clip.color;
      if (e.type !== "text") {
        e.sw = clip.sw;
        e.ls = clip.ls;
      }
    });
    toast("已应用样式");
  },
  setColor(color) {
    commit();
    editable().forEach(e => {
      e.color = color;
    });
  },
  setLine(patch) {
    commit();
    editable().forEach(e => Object.assign(e, patch));
  },
  flip(axis) {
    const list = editable();
    if (!list.length) return;
    commit();
    const u = union(list);
    list.forEach(e => {
      const c = center(e);
      if (axis === "h") {
        e.flipX = !e.flipX;
        moveCenterTo(e, { x: 2 * u.cx - c.x, y: c.y });
      } else {
        e.flipY = !e.flipY;
        moveCenterTo(e, { x: c.x, y: 2 * u.cy - c.y });
      }
      e.rot = -e.rot;
    });
  },
  align(kind) {
    const list = editable();
    if (list.length < 2) return;
    commit();
    const u = union(list);
    list.forEach(e => {
      const b = bounds(e),
        c = center(e);
      const dx = { left: u.l - b.l, hcenter: u.cx - b.cx, right: u.r - b.r }[kind] ?? 0;
      const dy = { top: u.t - b.t, vcenter: u.cy - b.cy, bottom: u.b - b.b }[kind] ?? 0;
      moveCenterTo(e, { x: c.x + dx, y: c.y + dy });
    });
  },
  distribute(axis) {
    const list = editable();
    if (list.length < 3) return;
    commit();
    const lo = axis === "h" ? "l" : "t",
      size = axis === "h" ? "w" : "h";
    const sorted = [...list].sort((a, b) => bounds(a)[lo] - bounds(b)[lo]);
    const u = union(list);
    const total = sorted.reduce((s, e) => s + bounds(e)[size], 0);
    const gap = ((axis === "h" ? u.w : u.h) - total) / (sorted.length - 1);
    let cursor = axis === "h" ? u.l : u.t;
    sorted.forEach(e => {
      const b = bounds(e),
        c = center(e),
        d = cursor - b[lo];
      moveCenterTo(e, axis === "h" ? { x: c.x + d, y: c.y } : { x: c.x, y: c.y + d });
      cursor += b[size] + gap;
    });
  },
  // 以最先选中的元素为准
  matchSize(dim) {
    const list = editable();
    if (list.length < 2) return;
    commit();
    const ref = list[0];
    list.slice(1).forEach(e => {
      const c = center(e);
      e[dim] = ref[dim];
      moveCenterTo(e, c);
    });
  },
  order(kind) {
    const ids = new Set(state.sel);
    if (!ids.size) return;
    commit();
    const picked = state.els.filter(e => ids.has(e.id)),
      rest = state.els.filter(e => !ids.has(e.id));
    if (kind === "top") state.els = [...rest, ...picked];
    else if (kind === "bottom") state.els = [...picked, ...rest];
    else {
      const step = kind === "up" ? 1 : -1;
      const arr = [...state.els];
      const idx = arr.map((e, i) => (ids.has(e.id) ? i : -1)).filter(i => i >= 0);
      (step > 0 ? idx.reverse() : idx).forEach(i => {
        const j = i + step;
        if (j < 0 || j >= arr.length || ids.has(arr[j].id)) return;
        [arr[i], arr[j]] = [arr[j], arr[i]];
      });
      state.els = arr;
    }
  },
  remove() {
    const ids = new Set(editable().map(e => e.id));
    if (!ids.size) return;
    commit();
    state.els = state.els.filter(e => !ids.has(e.id));
    state.sel = state.sel.filter(id => !ids.has(id));
  },
  copy() {
    if (state.sel.length) {
      state.clip = JSON.stringify(selected());
      toast("已复制");
    }
  },
  cut() {
    if (!editable().length) return;
    state.clip = JSON.stringify(editable());
    actions.remove();
  },
  paste() {
    if (!state.clip) return;
    commit();
    insertCopies(clone(JSON.parse(state.clip), 24, 24));
  },
  selectAll() {
    state.enteredGroup = null;
    setSel(state.els.filter(e => !e.locked));
  },
  exportImage() {
    toast("导出为图片（沿用现有导出窗口）");
  },
  editText() {
    toast("进入文字编辑（沿用现有行为）");
  },
};
const run = (name, ...args) => {
  closeMenus();
  actions[name](...args);
  render();
};

// ───────── 渲染 ─────────
const world = $("world"),
  stage = $("stage"),
  overlay = $("overlay"),
  guides = $("guides");
const layer = document.createElement("div");
world.prepend(layer);
world.append(guides, overlay);

const renderEl = e => {
  const fx = e.flipX ? -1 : 1,
    fy = e.flipY ? -1 : 1;
  const body =
    e.type === "poly"
      ? `<div class="body"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polygon points="${e.points}"/></svg></div>`
      : `<div class="body"></div>`;
  const textColor = e.type === "text" ? `color: var(--st-${e.color});` : "";
  // 翻转只镜像形状，文字反向抵消保持可读
  return `<div class="el ${e.type}${e.locked ? " locked" : ""}${state.sel.includes(e.id) ? " sel" : ""}" data-id="${e.id}"
    style="left:${e.x}px;top:${e.y}px;width:${e.w}px;height:${e.h}px;transform:rotate(${e.rot}deg) scale(${fx},${fy});
    --fill:var(--el-${e.color});--stroke:var(--st-${e.color});--sw:${e.sw}px;--ls:${e.ls}">
    ${body}<span class="label" style="transform:scale(${fx},${fy});${textColor}">${e.label}</span>
    <span class="lockmark" style="transform:scale(${fx},${fy})">${icon("lock")}</span></div>`;
};

const renderOverlay = () => {
  const list = selected();
  let html = "";
  // 组：选中整组时画组框；进入组后画组的虚线范围
  const gids = new Set(list.map(e => e.groupId).filter(Boolean));
  if (state.enteredGroup) gids.add(state.enteredGroup);
  gids.forEach(gid => {
    const u = union(groupMembers(gid));
    html += `<div class="groupbox" style="left:${u.l - 6}px;top:${u.t - 6}px;width:${u.w + 12}px;height:${u.h + 12}px"></div>`;
  });
  const g = state.gesture;
  const rotating = g?.kind === "rotate";
  if (list.length === 1 && !wholeGroup()) {
    const e = list[0];
    html += selBox(e.x, e.y, e.w, e.h, e.rot, e.locked, !!state.enteredGroup);
  } else if (list.length) {
    const u = rotating ? g.startUnion : union(list);
    html += selBox(
      u.l,
      u.t,
      u.w,
      u.h,
      rotating ? g.delta : 0,
      list.every(e => e.locked),
      false,
      list.length > 1 || !!wholeGroup()
    );
  }
  if (rotating) {
    const label = g.single
      ? `${norm(byId(g.ids[0]).rot)}°`
      : `${g.delta > 0 ? "+" : ""}${Math.round(g.delta)}°`;
    html += `<div class="badge" style="left:${g.pivot.x}px;top:${g.pivot.y - 10}px">${label}</div>`;
  }
  if (g?.kind === "marquee" && g.moved) {
    const l = Math.min(g.sx, g.cx),
      t = Math.min(g.sy, g.cy);
    html += `<div class="marquee" style="left:${l}px;top:${t}px;width:${Math.abs(g.cx - g.sx)}px;height:${Math.abs(g.cy - g.sy)}px"></div>`;
  }
  overlay.innerHTML = html;
};
const selBox = (x, y, w, h, rot, locked, member, multi = false) => {
  const cls = `selbox${locked ? " locked" : ""}${member ? " member" : ""}`;
  let inner = "";
  if (!locked) {
    inner += `<div class="rot" data-handle="rotate" title="旋转（按住 ⇧ 按 15° 吸附）">${icon("rotate")}</div>`;
    if (!multi) {
      [
        ["nw", 0, 0],
        ["ne", 100, 0],
        ["se", 100, 100],
        ["sw", 0, 100],
      ].forEach(([k, px, py]) => {
        inner += `<div class="handle" data-handle="${k}" style="left:${px}%;top:${py}%;pointer-events:auto;cursor:${k === "nw" || k === "se" ? "nwse" : "nesw"}-resize"></div>`;
      });
    }
  }
  return `<div class="${cls}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;transform:rotate(${rot}deg)">${inner}</div>`;
};

const attr = $("attr");
const btn = (act, ico, title, extra = "") =>
  `<button class="ib" data-act="${act}" title="${title}" ${extra}>${ico}</button>`;
const renderAttr = () => {
  const list = selected();
  const g = state.gesture;
  if (!list.length || (g && g.moved && g.kind !== "marquee")) {
    attr.classList.add("gone");
    return;
  }
  let html;
  if (allLocked()) {
    html = `<span class="lockstate">${icon("lock")}已锁定</span>${btn("toggleLock", `${icon("unlock")}解锁`, kbd("解锁 ⌘⇧L"))}<span class="sep"></span>${btn("more", icon("more"), "更多", 'data-menu="more"')}`;
  } else {
    const first = list.find(e => !e.locked);
    const gid = wholeGroup();
    html = `<button class="ib" data-pop="color" title="颜色"><span class="swatch" style="--fill:var(--el-${first.color});--stroke:var(--st-${first.color})"></span></button>`;
    if (first.type !== "text") html += btn("", icon("line"), "线型与粗细", 'data-pop="line"');
    html += `<span class="sep"></span>`;
    if (list.length > 1)
      html += btn("", `${icon("layers")}排列`, "对齐、均分与匹配尺寸", 'data-pop="arrange"');
    if (gid) html += btn("ungroup", `${icon("ungroup")}取消组合`, kbd("取消组合 ⌘⇧G"));
    else if (list.length > 1) html += btn("group", `${icon("group")}组合`, kbd("组合 ⌘G"));
    html += btn("toggleLock", icon("lock"), kbd("锁定 ⌘⇧L"));
    html += btn("more", icon("more"), "更多", 'data-menu="more"');
  }
  attr.innerHTML = html;
  const u = union(list);
  attr.style.left = `${u.cx + state.view.x}px`;
  attr.style.top = `${Math.max(56, u.t + state.view.y - 84)}px`;
  attr.classList.remove("gone");
};

const render = () => {
  layer.innerHTML = state.els.map(renderEl).join("");
  world.style.transform = `translate(${state.view.x}px, ${state.view.y}px)`;
  renderOverlay();
  renderAttr();
  renderBar();
  stage.classList.toggle("hand", state.tool === "hand" || state.spaceHand);
};
// ───────── 工具栏 ─────────
const TOOLS = [
  { key: "select", k: "V", ico: "pointer", name: "指针" },
  { key: "hand", k: "H", ico: "hand", name: "抓手" },
  { key: "text", k: "T", ico: "type", name: "文本" },
  { gap: true },
  { key: "rect", k: "R", ico: "square", name: "矩形" },
  { key: "ellipse", k: "O", ico: "circle", name: "圆形" },
  { key: "arrow", k: "A", ico: "arrow", name: "箭头" },
  { key: "frame", k: "F", ico: "frame", name: "画框" },
  { key: "pen", k: "P", ico: "pen", name: "手写" },
  { key: "mind", k: "M", ico: "mind", name: "思维导图" },
];
const bar = $("bar"),
  tip = $("tip");
const renderBar = () => {
  const active = state.spaceHand ? "hand" : state.tool;
  bar.innerHTML = TOOLS.map(t =>
    t.gap
      ? `<span class="sep"></span>`
      : `<button class="ib" data-tool="${t.key}" aria-pressed="${active === t.key}" aria-label="${t.name}">${icon(t.ico)}<span class="k">${t.k}</span></button>`
  ).join("");
};
const setTool = key => {
  const t = TOOLS.find(x => x.key === key);
  state.tool = key;
  if (["arrow", "frame", "pen", "mind"].includes(key))
    toast(`已切到「${t.name}」，设计稿只演示按键切换`);
  render();
};
bar.addEventListener("click", ev => {
  const b = ev.target.closest("[data-tool]");
  if (b) setTool(b.dataset.tool);
});
bar.addEventListener("pointerover", ev => {
  const b = ev.target.closest("[data-tool]");
  if (!b) return;
  const t = TOOLS.find(x => x.key === b.dataset.tool);
  const r = b.getBoundingClientRect(),
    s = $("stage").getBoundingClientRect();
  tip.innerHTML = `${t.name}<kbd>${t.k}</kbd>`;
  tip.style.left = `${r.left + r.width / 2 - s.left}px`;
  tip.classList.add("on");
});
bar.addEventListener("pointerleave", () => tip.classList.remove("on"));

// ───────── 弹层 ─────────
const pop = $("pop"),
  menu = $("menu"),
  submenu = $("submenu");
const closeMenus = () => {
  [pop, menu, submenu].forEach(m => m.classList.remove("on"));
  attr.querySelectorAll("[aria-expanded]").forEach(b => b.removeAttribute("aria-expanded"));
  state.menuOpen = null;
};
const placeUnder = (el, anchor) => {
  const r = anchor.getBoundingClientRect(),
    s = stage.getBoundingClientRect();
  el.style.left = `${r.left - s.left}px`;
  el.style.top = `${r.bottom - s.top + 6}px`;
};
const POPS = {
  color: () =>
    `<div class="hd">颜色</div><div class="swatches">${Object.entries(COLORS)
      .map(
        ([k, n]) =>
          `<button data-act="setColor" data-arg="${k}" title="${n}" aria-pressed="${selected()[0]?.color === k}"><span class="swatch" style="--fill:var(--el-${k});--stroke:var(--st-${k})"></span></button>`
      )
      .join("")}</div>`,
  line: () => {
    const e = editable()[0] ?? {};
    return `<div class="hd">线型</div><div class="rowbtns">
      <button class="ib" data-act="setLine" data-arg='{"ls":"solid"}' aria-pressed="${e.ls === "solid"}">实线</button>
      <button class="ib" data-act="setLine" data-arg='{"ls":"dashed"}' aria-pressed="${e.ls === "dashed"}">虚线</button></div>
      <div class="hd">粗细</div><div class="rowbtns">
      <button class="ib" data-act="setLine" data-arg='{"sw":1.5}' aria-pressed="${e.sw === 1.5}">细</button>
      <button class="ib" data-act="setLine" data-arg='{"sw":3}' aria-pressed="${e.sw === 3}">粗</button></div>`;
  },
  arrange: () => {
    const n = editable().length;
    const b = (act, arg, ico, title, min) =>
      `<button class="ib" data-act="${act}" data-arg="${arg}" title="${title}" ${n < min ? "disabled" : ""}>${icon(ico)}</button>`;
    return `<div class="hd">对齐</div><div class="grid">
      ${b("align", "left", "alignLeft", "左对齐", 2)}${b("align", "hcenter", "alignHCenter", "水平居中", 2)}${b("align", "right", "alignRight", "右对齐", 2)}
      ${b("align", "top", "alignTop", "顶部对齐", 2)}${b("align", "vcenter", "alignVCenter", "垂直居中", 2)}${b("align", "bottom", "alignBottom", "底部对齐", 2)}</div>
      <div class="hd">均分与尺寸</div><div class="grid">
      ${b("distribute", "h", "distH", "横向均分（3 个以上）", 3)}${b("distribute", "v", "distV", "纵向均分（3 个以上）", 3)}<span></span>
      ${b("matchSize", "w", "matchW", "匹配宽度（以最先选中的为准）", 2)}${b("matchSize", "h", "matchH", "匹配高度（以最先选中的为准）", 2)}</div>`;
  },
};
const openPop = (name, anchor) => {
  const wasOpen = state.menuOpen === name;
  closeMenus();
  if (wasOpen) return;
  pop.innerHTML = POPS[name]();
  placeUnder(pop, anchor);
  pop.classList.add("on");
  anchor.setAttribute("aria-expanded", "true");
  state.menuOpen = name;
};
// ───────── 统一菜单：右键与「⋯」同一组分区，顺序对所有元素一致 ─────────
const item = (act, ico, text, keys = "", opt = {}) => ({ act, ico, text, keys, ...opt });
const elementMenu = () => {
  const list = selected(),
    locked = allLocked(),
    n = editable().length;
  const lockWhy = locked ? "已锁定" : "";
  const gid = wholeGroup();
  const single = list.length === 1 ? list[0] : null;
  const special =
    single && !locked
      ? single.type === "text"
        ? [item("editText", "type", "编辑文字", "Enter")]
        : [item("editText", "type", "编辑形状文字", "Enter")]
      : [];
  return [
    [
      item("cut", "cut", "剪切", "⌘X", { why: lockWhy }),
      item("copy", "copy", "复制", "⌘C"),
      item("paste", "paste", "粘贴", "⌘V", { why: state.clip ? "" : "剪贴板为空" }),
      item("duplicate", "duplicate", "创建副本", "⌘D"),
    ],
    [
      item("copyStyle", "brush", "复制样式", "⌘⌥C", {
        why: list.length === 1 ? "" : "只选一个元素",
      }),
      item("pasteStyle", "brush", "粘贴样式", "⌘⌥V", {
        why: lockWhy || (state.styleClip ? "" : "先复制样式"),
      }),
    ],
    [item("", "layers", "排列", "", { sub: "arrange", why: lockWhy })],
    [
      gid
        ? item("ungroup", "ungroup", "取消组合", "⌘⇧G", { why: lockWhy })
        : item("group", "group", "组合", "⌘G", { why: lockWhy || (n < 2 ? "选中两个以上" : "") }),
      item("toggleLock", locked ? "unlock" : "lock", locked ? "解锁" : "锁定", "⌘⇧L"),
    ],
    special,
    [
      item("exportImage", "image", "导出为图片"),
      item("remove", "trash", "删除", "⌫", { why: lockWhy, danger: true }),
    ],
  ].filter(sec => sec.length);
};
const canvasMenu = () => [
  [
    item("paste", "paste", "粘贴", "⌘V", { why: state.clip ? "" : "剪贴板为空" }),
    item("selectAll", "pointer", "全选", "⌘A"),
  ],
  [item("exportImage", "image", "导出白板为图片")],
];
const arrangeMenu = () => {
  const n = editable().length;
  const align = (arg, ico, text) =>
    item("align", ico, text, "", { arg, why: n < 2 ? "选中两个以上" : "" });
  return [
    [
      item("order", "top", "移至顶层", "⌘⌥]", { arg: "top" }),
      item("order", "up", "上移一层", "⌘]", { arg: "up" }),
      item("order", "down", "下移一层", "⌘[", { arg: "down" }),
      item("order", "bottom", "移至底层", "⌘⌥[", { arg: "bottom" }),
    ],
    [
      align("left", "alignLeft", "左对齐"),
      align("hcenter", "alignHCenter", "水平居中"),
      align("right", "alignRight", "右对齐"),
      align("top", "alignTop", "顶部对齐"),
      align("vcenter", "alignVCenter", "垂直居中"),
      align("bottom", "alignBottom", "底部对齐"),
    ],
    [
      item("flip", "flipH", "水平翻转", "⇧H", { arg: "h" }),
      item("flip", "flipV", "垂直翻转", "⇧V", { arg: "v" }),
    ],
  ];
};
const menuHtml = sections =>
  sections
    .map(sec =>
      sec
        .map(
          it =>
            `<button class="mi${it.danger ? " danger" : ""}${it.sub ? " sub" : ""}" ${it.why ? "disabled" : ""} data-act="${it.act}" ${it.arg ? `data-arg="${it.arg}"` : ""} ${it.sub ? `data-sub="${it.sub}"` : ""}>
    ${icon(it.ico)}<span class="tx">${it.text}</span>${it.why ? `<span class="why">${it.why}</span>` : it.keys ? `<kbd>${kbd(it.keys)}</kbd>` : ""}</button>`
        )
        .join("")
    )
    .join(`<div class="div"></div>`);
const openMenu = (x, y) => {
  closeMenus();
  menu.innerHTML = menuHtml(state.sel.length ? elementMenu() : canvasMenu());
  const s = stage.getBoundingClientRect();
  menu.style.left = `${Math.min(x, s.width - 240)}px`;
  menu.style.top = `${Math.min(y, s.height - menu.offsetHeight - 12)}px`;
  menu.classList.add("on");
  state.menuOpen = "menu";
};
const openSub = anchor => {
  submenu.innerHTML = menuHtml(arrangeMenu());
  const r = anchor.getBoundingClientRect(),
    s = stage.getBoundingClientRect();
  const left = r.right - s.left + 4;
  submenu.style.left = `${left + 210 > s.width ? r.left - s.left - 204 : left}px`;
  submenu.style.top = `${Math.min(r.top - s.top - 5, s.height - submenu.offsetHeight - 12)}px`;
  submenu.classList.add("on");
};
const parseArg = raw => {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};
[attr, pop, menu, submenu].forEach(host => {
  host.addEventListener("pointerdown", ev => ev.stopPropagation());
  host.addEventListener("click", ev => {
    const b = ev.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.pop) return openPop(b.dataset.pop, b);
    if (b.dataset.menu === "more") {
      const wasOpen = state.menuOpen === "more";
      closeMenus();
      if (wasOpen) return;
      menu.innerHTML = menuHtml(elementMenu());
      placeUnder(menu, b);
      menu.classList.add("on");
      b.setAttribute("aria-expanded", "true");
      state.menuOpen = "more";
      return;
    }
    if (b.dataset.sub) return openSub(b);
    if (b.dataset.act) run(b.dataset.act, parseArg(b.dataset.arg));
  });
});
menu.addEventListener("pointerover", ev => {
  const b = ev.target.closest(".mi");
  if (!b) return;
  if (b.dataset.sub && !b.disabled) openSub(b);
  else submenu.classList.remove("on");
});

// ───────── 指针手势 ─────────
const toWorld = ev => {
  const s = stage.getBoundingClientRect();
  return { x: ev.clientX - s.left - state.view.x, y: ev.clientY - s.top - state.view.y };
};
const create = (type, p) => {
  commit();
  const size = type === "text" ? [140, 40] : type === "ellipse" ? [110, 110] : [140, 84];
  const e = shape(
    type,
    p.x - size[0] / 2,
    p.y - size[1] / 2,
    size[0],
    size[1],
    type === "text" ? "文本" : "",
    { color: "blue" }
  );
  state.els.push(e);
  setSel([e]);
  state.tool = "select";
};

// 按下时会重绘元素层，事件目标可能已脱离文档，统一按坐标命中
const hit = ev => document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".el");

stage.addEventListener("contextmenu", ev => {
  ev.preventDefault();
  const elNode = hit(ev);
  if (elNode) {
    const e = byId(elNode.dataset.id);
    if (!state.sel.includes(e.id)) setSel(targetsOf(e));
  } else {
    state.sel = [];
    state.enteredGroup = null;
  }
  render();
  const s = stage.getBoundingClientRect();
  openMenu(ev.clientX - s.left, ev.clientY - s.top);
});

stage.addEventListener("dblclick", ev => {
  const elNode = hit(ev);
  if (!elNode) return;
  const e = byId(elNode.dataset.id);
  if (e.groupId && state.enteredGroup !== e.groupId) {
    state.enteredGroup = e.groupId;
    setSel([e]);
    render();
    toast("已进入组，点组外退出");
  }
});
// ───────── 吸附：边缘 / 中线 + 等间距 ─────────
const SNAP = 6;
const AXES = {
  x: { lo: "l", hi: "r", mid: "cx", size: "w", cLo: "t", cHi: "b" },
  y: { lo: "t", hi: "b", mid: "cy", size: "h", cLo: "l", cHi: "r" },
};
const overlapCross = (a, b, A) => a[A.cLo] < b[A.cHi] && a[A.cHi] > b[A.cLo];
const crossMid = (a, b, A) => (Math.max(a[A.cLo], b[A.cLo]) + Math.min(a[A.cHi], b[A.cHi])) / 2;
const snapAxis = (U, others, axis) => {
  const A = AXES[axis];
  let best = null;
  const consider = (d, info) => {
    if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, ...info };
  };
  others.forEach(o => {
    [U[A.lo], U[A.mid], U[A.hi]].forEach(a =>
      [o[A.lo], o[A.mid], o[A.hi]].forEach(b => consider(b - a, { line: { at: b, o } }))
    );
  });
  const row = others.filter(o => overlapCross(o, U, A));
  const left = row.filter(o => o[A.hi] <= U[A.mid]).sort((a, b) => b[A.hi] - a[A.hi])[0];
  const right = row.filter(o => o[A.lo] >= U[A.mid]).sort((a, b) => a[A.lo] - b[A.lo])[0];
  const neighbor = (o, dir) =>
    others
      .filter(
        x => x !== o && overlapCross(x, o, A) && (dir < 0 ? x[A.hi] <= o[A.lo] : x[A.lo] >= o[A.hi])
      )
      .sort((a, b) => (dir < 0 ? b[A.hi] - a[A.hi] : a[A.lo] - b[A.lo]))[0];
  if (left && right) {
    const lo = (left[A.hi] + right[A.lo] - U[A.size]) / 2;
    consider(lo - U[A.lo], {
      gaps: [
        [left, "U"],
        ["U", right],
      ],
    });
  }
  if (left) {
    const ll = neighbor(left, -1);
    if (ll)
      consider(left[A.hi] + (left[A.lo] - ll[A.hi]) - U[A.lo], {
        gaps: [
          [ll, left],
          [left, "U"],
        ],
      });
  }
  if (right) {
    const rr = neighbor(right, 1);
    if (rr)
      consider(right[A.lo] - (rr[A.lo] - right[A.hi]) - U[A.size] - U[A.lo], {
        gaps: [
          ["U", right],
          [right, rr],
        ],
      });
  }
  return best;
};
const shiftBox = (b, dx, dy) => ({
  ...b,
  l: b.l + dx,
  r: b.r + dx,
  cx: b.cx + dx,
  t: b.t + dy,
  b: b.b + dy,
  cy: b.cy + dy,
});
const drawGuides = (U, sx, sy) => {
  let svg = "";
  [
    ["x", sx],
    ["y", sy],
  ].forEach(([axis, s]) => {
    if (!s) return;
    const A = AXES[axis];
    if (s.line) {
      const lo = Math.min(U[A.cLo], s.line.o[A.cLo]) - 8,
        hi = Math.max(U[A.cHi], s.line.o[A.cHi]) + 8;
      svg +=
        axis === "x"
          ? `<line class="ln" x1="${s.line.at}" y1="${lo}" x2="${s.line.at}" y2="${hi}"/>`
          : `<line class="ln" x1="${lo}" y1="${s.line.at}" x2="${hi}" y2="${s.line.at}"/>`;
    }
    (s.gaps ?? []).forEach(([p, q]) => {
      const a = p === "U" ? U : p,
        b = q === "U" ? U : q;
      const from = a[A.hi],
        to = b[A.lo],
        c = crossMid(a, b, A),
        mid = (from + to) / 2,
        v = Math.round(to - from);
      const seg = (x1, y1, x2, y2, cls) =>
        axis === "x"
          ? `<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`
          : `<line class="${cls}" x1="${y1}" y1="${x1}" x2="${y2}" y2="${x2}"/>`;
      svg +=
        seg(from, c, to, c, "gap") +
        seg(from, c - 4, from, c + 4, "tick") +
        seg(to, c - 4, to, c + 4, "tick");
      const [tx, ty] = axis === "x" ? [mid, c - 6] : [c + 18, mid + 4];
      svg += `<rect class="gapbg" x="${tx - 14}" y="${ty - 10}" width="28" height="13" rx="3"/><text class="gaptx" x="${tx}" y="${ty}">${v}</text>`;
    });
  });
  guides.innerHTML = svg;
};
stage.addEventListener("pointerdown", ev => {
  if (ev.button !== 0) return;
  closeMenus();
  const p = toWorld(ev);
  stage.setPointerCapture(ev.pointerId);
  if (state.tool === "hand" || state.spaceHand) {
    state.gesture = {
      kind: "pan",
      sx: ev.clientX,
      sy: ev.clientY,
      vx: state.view.x,
      vy: state.view.y,
    };
    stage.classList.add("grabbing");
    return;
  }
  if (["rect", "ellipse", "text"].includes(state.tool)) {
    create(state.tool, p);
    render();
    return;
  }
  const handle = ev.target.closest("[data-handle]");
  if (handle) return startHandle(handle.dataset.handle, p);
  const additive = ev.shiftKey || ev.metaKey || ev.ctrlKey;
  const node = hit(ev);
  const e = node && byId(node.dataset.id);
  if (e && state.enteredGroup && e.groupId !== state.enteredGroup) state.enteredGroup = null;
  if (!e) {
    if (!additive) {
      state.sel = [];
      state.enteredGroup = null;
    }
    state.gesture = { kind: "marquee", sx: p.x, sy: p.y, cx: p.x, cy: p.y, base: [...state.sel] };
  } else if (e.locked) {
    // 锁定元素上按下：不动就选中它，拖动则框选
    if (!additive) state.sel = [];
    state.gesture = {
      kind: "marquee",
      sx: p.x,
      sy: p.y,
      cx: p.x,
      cy: p.y,
      base: [...state.sel],
      fromLocked: e.id,
    };
  } else {
    const targets = targetsOf(e);
    if (additive) {
      const has = targets.every(t => state.sel.includes(t.id));
      state.sel = has
        ? state.sel.filter(id => !targets.some(t => t.id === id))
        : [...state.sel, ...targets.map(t => t.id)];
      render();
      return;
    }
    if (!state.sel.includes(e.id)) setSel(targets);
    let ids = editable().map(x => x.id);
    let committed = false;
    if (ev.altKey && ids.length) {
      commit();
      committed = true;
      const copies = clone(editable(), 0, 0);
      insertCopies(copies);
      ids = copies.map(x => x.id);
      toast("拖出副本");
    }
    state.gesture = {
      kind: "move",
      p0: p,
      ids,
      committed,
      starts: ids.map(id => ({ id, x: byId(id).x, y: byId(id).y })),
    };
  }
  render();
});

const startHandle = (kind, p) => {
  const list = editable();
  if (!list.length) return;
  if (kind === "rotate") {
    const u = union(list);
    const single = list.length === 1;
    const pivot = single ? center(list[0]) : { x: u.cx, y: u.cy };
    state.gesture = {
      kind: "rotate",
      single,
      pivot,
      startUnion: u,
      delta: 0,
      ids: list.map(e => e.id),
      a0: (Math.atan2(p.y - pivot.y, p.x - pivot.x) * 180) / Math.PI,
      starts: list.map(e => ({ id: e.id, rot: e.rot, c: center(e) })),
    };
  } else {
    const e = list[0];
    state.gesture = { kind: "resize", corner: kind, id: e.id, start: { ...e } };
  }
  render();
};
const ensureCommit = g => {
  if (!g.committed) {
    commit();
    g.committed = true;
  }
};
stage.addEventListener("pointermove", ev => {
  const g = state.gesture;
  if (!g) return;
  const p = toWorld(ev);
  if (g.kind === "pan") {
    state.view.x = g.vx + ev.clientX - g.sx;
    state.view.y = g.vy + ev.clientY - g.sy;
  } else if (g.kind === "move") {
    const dx0 = p.x - g.p0.x,
      dy0 = p.y - g.p0.y;
    if (!g.moved && Math.hypot(dx0, dy0) < 3) return;
    g.moved = true;
    ensureCommit(g);
    g.starts.forEach(s => {
      const e = byId(s.id);
      e.x = s.x + dx0;
      e.y = s.y + dy0;
    });
    const moving = g.ids.map(byId);
    let U = union(moving),
      dx = 0,
      dy = 0,
      sx = null,
      sy = null;
    // 拖动中按住 ⌘ / Ctrl 临时关闭吸附
    if (!(ev.metaKey || ev.ctrlKey)) {
      const others = state.els.filter(e => !g.ids.includes(e.id)).map(bounds);
      sx = snapAxis(U, others, "x");
      sy = snapAxis(U, others, "y");
      dx = sx?.d ?? 0;
      dy = sy?.d ?? 0;
      moving.forEach(e => {
        e.x += dx;
        e.y += dy;
      });
      U = shiftBox(U, dx, dy);
    }
    drawGuides(U, sx, sy);
  } else if (g.kind === "rotate") {
    ensureCommit(g);
    const a = (Math.atan2(p.y - g.pivot.y, p.x - g.pivot.x) * 180) / Math.PI;
    let delta = a - g.a0;
    if (g.single) {
      const r0 = g.starts[0].rot;
      let r = r0 + delta;
      if (ev.shiftKey) r = Math.round(r / 15) * 15;
      else {
        const q = Math.round(r / 90) * 90;
        if (Math.abs(r - q) < 4) r = q;
      }
      delta = r - r0;
    } else if (ev.shiftKey) delta = Math.round(delta / 15) * 15;
    g.delta = delta;
    g.starts.forEach(s => {
      const e = byId(s.id);
      e.rot = s.rot + delta;
      moveCenterTo(e, rotateAround(s.c, g.pivot, delta));
    });
  } else if (g.kind === "resize") {
    ensureCommit(g);
    const s = g.start,
      e = byId(g.id);
    const sxn = g.corner.includes("e") ? 1 : -1,
      syn = g.corner.includes("s") ? 1 : -1;
    const c0 = center(s);
    const anchor = rotateAround(
      { x: c0.x - (sxn * s.w) / 2, y: c0.y - (syn * s.h) / 2 },
      c0,
      s.rot
    );
    const local = rotateAround(p, anchor, -s.rot);
    let w = Math.max(24, (local.x - anchor.x) * sxn),
      h = Math.max(24, (local.y - anchor.y) * syn);
    if (ev.shiftKey) {
      const k = Math.max(w / s.w, h / s.h);
      w = s.w * k;
      h = s.h * k;
    }
    e.w = w;
    e.h = h;
    moveCenterTo(
      e,
      rotateAround({ x: anchor.x + (sxn * w) / 2, y: anchor.y + (syn * h) / 2 }, anchor, s.rot)
    );
  } else if (g.kind === "marquee") {
    g.cx = p.x;
    g.cy = p.y;
    if (!g.moved && Math.hypot(g.cx - g.sx, g.cy - g.sy) < 3) return;
    g.moved = true;
    const box = {
      l: Math.min(g.sx, g.cx),
      r: Math.max(g.sx, g.cx),
      t: Math.min(g.sy, g.cy),
      b: Math.max(g.sy, g.cy),
    };
    const hits = state.els.filter(e => {
      if (e.locked) return false;
      const b = bounds(e);
      return b.l < box.r && b.r > box.l && b.t < box.b && b.b > box.t;
    });
    const ids = new Set(g.base);
    hits.forEach(e => targetsOf(e).forEach(t => ids.add(t.id)));
    state.sel = [...ids];
  }
  render();
});
const endGesture = () => {
  const g = state.gesture;
  if (!g) return;
  if (g.kind === "marquee" && !g.moved && g.fromLocked) state.sel = [...g.base, g.fromLocked];
  state.gesture = null;
  guides.innerHTML = "";
  stage.classList.remove("grabbing");
  render();
};
stage.addEventListener("pointerup", endGesture);
stage.addEventListener("pointercancel", endGesture);

// ───────── 键盘 ─────────
const TOOL_KEYS = Object.fromEntries(TOOLS.filter(t => t.k).map(t => [t.k.toLowerCase(), t.key]));
const NUDGE = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
window.addEventListener("keydown", ev => {
  const mod = ev.metaKey || ev.ctrlKey,
    k = ev.key.toLowerCase();
  const code = ev.code;
  const act = (name, ...args) => {
    ev.preventDefault();
    run(name, ...args);
  };
  if (ev.key === " " && !ev.repeat) {
    ev.preventDefault();
    state.spaceHand = true;
    render();
    return;
  }
  if (ev.key === " ") {
    ev.preventDefault();
    return;
  }
  if (ev.key === "Escape") {
    closeMenus();
    if (state.enteredGroup) {
      const gid = state.enteredGroup;
      state.enteredGroup = null;
      setSel(groupMembers(gid));
    } else state.sel = [];
    state.tool = "select";
    return render();
  }
  if (mod && ev.altKey && code === "KeyC") return act("copyStyle");
  if (mod && ev.altKey && code === "KeyV") return act("pasteStyle");
  if (mod && ev.altKey && code === "BracketRight") return act("order", "top");
  if (mod && ev.altKey && code === "BracketLeft") return act("order", "bottom");
  if (mod && ev.shiftKey && k === "z") return (ev.preventDefault(), redo());
  if (mod && ev.shiftKey && k === "g") return act("ungroup");
  if (mod && ev.shiftKey && k === "l") return act("toggleLock");
  if (mod && k === "z") return (ev.preventDefault(), undo());
  if (mod && k === "y") return (ev.preventDefault(), redo());
  if (mod && k === "g") return act("group");
  if (mod && k === "d") return act("duplicate");
  if (mod && k === "a") return act("selectAll");
  if (mod && k === "c") return act("copy");
  if (mod && k === "x") return act("cut");
  if (mod && k === "v") return act("paste");
  if (mod && code === "BracketRight") return act("order", "up");
  if (mod && code === "BracketLeft") return act("order", "down");
  if (mod) return;
  if (ev.shiftKey && k === "h") return act("flip", "h");
  if (ev.shiftKey && k === "v") return act("flip", "v");
  if (k === "delete" || k === "backspace") return act("remove");
  if (NUDGE[ev.key] && editable().length) {
    ev.preventDefault();
    commit();
    const [dx, dy] = NUDGE[ev.key].map(v => v * (ev.shiftKey ? 10 : 1));
    editable().forEach(e => {
      e.x += dx;
      e.y += dy;
    });
    return render();
  }
  if (!ev.shiftKey && !ev.altKey && TOOL_KEYS[k]) return setTool(TOOL_KEYS[k]);
});
window.addEventListener("keyup", ev => {
  if (ev.key === " ") {
    state.spaceHand = false;
    render();
  }
});
window.addEventListener("blur", () => {
  state.spaceHand = false;
  render();
});
// ───────── 提示、场景、快捷键卡 ─────────
let toastTimer;
const toast = text => {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), 1800);
};

const KEYS = [
  ["旋转吸附 15°", "拖手柄 + ⇧"],
  ["水平 / 垂直翻转", "⇧H / ⇧V"],
  ["组合 / 取消组合", "⌘G / ⌘⇧G"],
  ["锁定 / 解锁", "⌘⇧L"],
  ["创建副本", "⌘D"],
  ["拖出副本", "⌥ + 拖动"],
  ["临时关闭吸附", "拖动中按 ⌘"],
  ["复制 / 粘贴样式", "⌘⌥C / ⌘⌥V"],
  ["上移 / 下移一层", "⌘] / ⌘["],
  ["移至顶层 / 底层", "⌘⌥] / ⌘⌥["],
  ["微调 1 / 10px", "方向键 / ⇧+方向键"],
  ["临时抓手", "按住空格"],
  ["退出组 / 取消选择", "Esc"],
];
const keys = $("keys");
keys.innerHTML = `<h3>快捷键</h3>${KEYS.map(([n, k]) => `<div class="r"><span>${n}</span><kbd>${kbd(k)}</kbd></div>`).join("")}`;
$("keysToggle").addEventListener("click", () => keys.classList.toggle("gone"));

const themeBtn = $("themeToggle");
themeBtn.addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme !== "cocoa";
  document.documentElement.dataset.theme = dark ? "cocoa" : "";
  themeBtn.textContent = dark ? "浅色" : "深色";
});

const scenesNav = $("scenes");
const loadScene = key => {
  const sc = SCENES.find(s => s.key === key);
  state.els = sc.build();
  state.sel = sc.select.map(i => state.els[i].id);
  Object.assign(state, {
    enteredGroup: null,
    tool: "select",
    undo: [],
    redo: [],
    lastDup: null,
    gesture: null,
    view: { x: 0, y: 0 },
  });
  closeMenus();
  $("brief").innerHTML = sc.brief.replace(/<kbd>([^<]*)<\/kbd>/g, (_, s) => `<kbd>${kbd(s)}</kbd>`);
  scenesNav
    .querySelectorAll("button")
    .forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scene === key)));
  keys.classList.toggle("gone", !sc.keys);
  render();
};
scenesNav.innerHTML = SCENES.map(s => `<button data-scene="${s.key}">${s.name}</button>`).join("");
scenesNav.addEventListener("click", ev => {
  const b = ev.target.closest("[data-scene]");
  if (b) loadScene(b.dataset.scene);
});
loadScene(new URLSearchParams(location.search).get("scene") ?? "rotate");

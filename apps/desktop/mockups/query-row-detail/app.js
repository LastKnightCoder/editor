// 设计稿交互：状态全部在内存，刷新即重置
const S = {
  mode: "light",
  narrow: false,
  order: ROWS.map(r => r.id),
  openId: null,
  status: "ok", // ok | loading | readError | deleted | saveError
  goneId: null,
  sumOpen: false,
  qfOpen: false,
  done: {},
  edits: {},
  toast: "",
};
const $ = s => document.querySelector(s);
const byId = id => ROWS.find(r => r.id === id);
const esc = s =>
  String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const visible = () => S.order.filter(id => id !== S.goneId);
const locked = () => S.status === "saveError";

const SCENES = [
  ["r1", "正文"],
  ["r2", "长标题·多字段·长文"],
  ["r3", "空正文"],
  ["r4", "分段日记"],
  ["r5", "日记单段"],
  ["r6", "独立待办"],
  ["r7", "正文任务"],
  ["r8", "周期任务"],
  ["r10", "只有字段"],
];
const STATES = [
  ["ok", "正常"],
  ["loading", "加载中"],
  ["readError", "读取失败"],
  ["deleted", "来源已删除"],
  ["saveError", "保存失败"],
  ["left", "离开结果"],
];

function renderCtrl() {
  const isContent = S.openId && byId(S.openId).target === "content";
  const opt = (on, attr, label, na) =>
    `<button class="opt${on ? " on" : ""}${na ? " na" : ""}" ${attr}>${label}</button>`;
  $("#ctrl").innerHTML = `
    <h1>查询结果详情</h1><span class="demo">设计稿 · 演示数据，内容均为虚构</span>
    <span class="lbl">打开</span>
    ${SCENES.map(([id, l]) => opt(S.openId === id, `data-scene="${id}"`, l)).join("")}
    <span class="br"></span>
    <span class="lbl" style="margin-left:0">模拟状态</span>
    ${STATES.map(([k, l]) => {
      const on = k === "left" ? S.goneId === S.openId && !!S.openId : S.status === k;
      const na = !S.openId || (k !== "left" && k !== "ok" && !isContent);
      return opt(on, `data-state="${k}"`, l, na);
    }).join("")}
    <span class="lbl">查询</span>
    ${opt(false, 'data-act="resort"', "刷新并重排")}
    ${opt(false, 'data-act="switchdb"', "切换数据库")}
    <span class="lbl">窗口</span>
    ${opt(!S.narrow, 'data-w="wide"', "宽 1280")}${opt(S.narrow, 'data-w="narrow"', "窄 760")}
    <span class="lbl">主题</span>
    ${opt(S.mode === "light", 'data-m="light"', ic("sun", "s"))}${opt(S.mode === "dark", 'data-m="dark"', ic("moon", "s"))}`;
  $("#ctrl")
    .querySelectorAll("[data-m]")
    .forEach(b => b.setAttribute("aria-label", b.dataset.m === "light" ? "浅色" : "深色"));
}

// 每个场景说明：已有能力 / 待接入，以及这一屏想评审什么
const CAP = {
  content: [
    "已有能力",
    "正文复用原 contentId 与正文会话；字段只读。重做的是布局、头部归属与异常态。",
  ],
  diary: ["已有能力", "每段独立编辑器、独立会话；不合并、不串写。新增段落时间标签与聚焦细线。"],
  task: ["待接入", "复用 TodoDrawer / DocTaskDrawer 业务件，在查询页原位打开，不跳走。"],
  fields: ["已有能力", "无 detail 目标（汇总行）只展示字段，弹窗收窄，不留空白正文区。"],
  table: [
    "",
    "悬停主列出现「展开」小钮，图标随目标类型变化；点标题文字同样打开。J / K 切换，Esc 关闭。",
  ],
};
function capKey(r) {
  if (!r) return "table";
  if (r.target === "task") return "task";
  if (!r.target) return "fields";
  return r.kind === "diary" ? "diary" : "content";
}
function renderCaption() {
  const [tag, text] = CAP[capKey(S.openId && byId(S.openId))];
  $("#caption").innerHTML =
    (tag ? `<span class="cap-tag${tag === "待接入" ? " todo" : ""}">${tag}</span>` : "") +
    `<span>${text}</span>`;
}

const TAGC = {
  读书: "c1",
  专注: "c3",
  写作: "c3",
  方法: "c4",
  日常: "c1",
  项目: "",
  习惯: "c1",
  器材: "c4",
  工具: "",
};
function openIcon(r) {
  return r.target === "task" ? "panel" : r.target ? "card" : "rowdb";
}
function renderTable() {
  const rows = S.order.map(byId);
  return `
  <div class="qp-h">
    <div><div class="crumb">${ic("db", "s")} 查询数据库</div><div class="title">本月在读与在做</div></div>
    <span class="sp"></span>
    <span class="pill"><span class="dot"></span>实时 · ${visible().length} 条</span>
  </div>
  <div class="vtabs"><span class="on">表格</span><span>看板</span><span>日历</span></div>
  <div class="tbl-wrap"><table class="tbl">
    <thead><tr>${COLUMNS.map(c => `<th>${c.title}</th>`).join("")}</tr></thead>
    <tbody>${rows
      .map(r => {
        const k = KIND[r.kind];
        const cls = [r.id === S.openId ? "active" : "", r.id === S.goneId ? "gone" : ""].join(" ");
        const label = r.target === "task" ? "打开任务" : r.target ? "展开" : "字段";
        return `<tr class="${cls}" data-row="${r.id}">
        <td class="prim"><div class="prim-in"><span class="kind">${ic(k.icon, "s")}</span>
          <span class="prim-t" data-open="${r.id}">${esc(r.title)}</span>
          <button class="open-btn" data-open="${r.id}" aria-label="${label}">${ic(openIcon(r), "xs")}${label}</button></div></td>
        <td class="mut">${k.label}</td>
        <td>${r.tags.map(t => `<span class="chip ${TAGC[t] || ""}">${t}</span>`).join("")}</td>
        <td class="num">${r.words == null ? "" : r.words.toLocaleString()}</td>
        <td class="mut">${r.updated}</td>
        <td>${r.source ? `<button class="src-link" data-src="${r.id}">${esc(r.source)} ${ic("ext", "xs")}</button>` : ""}</td>
      </tr>`;
      })
      .join("")}</tbody></table></div>`;
}

// 上一条/下一条：离开结果的行按它在原顺序里的位置继续走
function neighbor(dir) {
  const i = S.order.indexOf(S.openId);
  for (let j = i + dir; j >= 0 && j < S.order.length; j += dir) {
    if (S.order[j] !== S.goneId) return S.order[j];
  }
  return null;
}
const LOCK_WHY = "有未保存的改动，先重试保存或放弃改动";

function header(r) {
  const k = KIND[r.kind];
  const lk = locked();
  const why = lk ? `title="${LOCK_WHY}"` : "";
  const gone = S.goneId === r.id;
  const v = visible();
  const pos = gone
    ? `<span class="pos gone">不在结果中</span>`
    : `<span class="pos">${v.indexOf(r.id) + 1} / ${v.length}</span>`;
  const deleted = S.status === "deleted";
  const crumb = !r.source
    ? `<span class="crumb-plain">${ic(k.icon, "s")} ${k.label}</span>`
    : `<button class="crumb-btn" data-act="src" ${lk || deleted ? "disabled" : ""} ${why} aria-label="打开原文：${esc(r.source)}">
        ${ic(k.icon, "s")}<span>${k.label}</span><span class="sep">·</span><span class="st">${esc(r.source)}</span>
        <span class="go">${ic("ext", "xs")}</span></button>`;
  return `<div class="dh">${crumb}<span class="sp"></span>${pos}
    <button class="ib" data-act="prev" aria-label="上一条（K）" ${!neighbor(-1) || lk ? "disabled" : ""} ${why}>${ic("up")}</button>
    <button class="ib" data-act="next" aria-label="下一条（J）" ${!neighbor(1) || lk ? "disabled" : ""} ${why}>${ic("down")}</button>
    <button class="ib" data-act="close" aria-label="关闭（Esc）" ${lk ? "disabled" : ""} ${why}>${ic("x")}</button></div>`;
}

function fieldList(r) {
  const base = [
    ["类型", KIND[r.kind].label, "text"],
    ["标签", r.tags.join("、"), "tag"],
    ["字数", r.words == null ? "" : r.words.toLocaleString(), "num", true],
    ["更新于", r.updated, "date"],
    ["来源", r.source, "link"],
  ];
  const extra = Object.entries(r.extra || {}).map(([k, v]) => [k, v, "text"]);
  return base.concat(extra);
}
function propRows(list) {
  return list
    .map(
      ([
        k,
        v,
        t,
        calc,
      ]) => `<div class="prop"><span class="k">${ic(t, "s")}${k}${calc ? '<span class="calc-b">计算</span>' : ""}</span>
      <span class="v${v ? "" : " empty"}">${
        t === "link" && v
          ? `<button class="lnk" data-act="src" ${locked() ? "disabled" : ""}>${esc(v)} ${ic("ext", "xs")}</button>`
          : v
            ? esc(v)
            : "空"
      }</span></div>`
    )
    .join("");
}
function rail(r) {
  return `<aside class="rail" aria-label="查询字段"><div class="rail-h">${ic("lock", "xs")}查询字段 · 只读</div>${propRows(fieldList(r))}</aside>`;
}
// 窄窗口：标题下一行摘要，正文紧随
function summary(r) {
  const list = fieldList(r).filter(f => f[1] && f[0] !== "类型");
  const top = list.slice(0, 3);
  return `<div class="sum">${top.map(([k, v]) => `<span><span class="k">${k}</span>${esc(v)}</span>`).join("")}
    <button class="sum-more" data-act="sum" aria-expanded="${S.sumOpen}">${ic("lock", "xs")}全部 ${fieldList(r).length} 个字段 ${ic(S.sumOpen ? "up" : "down", "xs")}</button></div>
    ${S.sumOpen ? `<div class="sum-all">${propRows(fieldList(r))}</div>` : ""}`;
}

const html = blocks =>
  blocks.map(b => (b.q ? `<blockquote>${esc(b.q)}</blockquote>` : `<p>${esc(b.p)}</p>`)).join("");
// 编辑内容按「行 + 段」记住：刷新、重排、离开结果都不重建会话
function editor(r, key, blocks, ph) {
  const k = `${r.id}:${key}`;
  const content = k in S.edits ? S.edits[k] : html(blocks);
  return `<div class="body" contenteditable="true" spellcheck="false" data-ek="${k}" data-ph="${ph}" aria-label="正文">${content}</div>`;
}
function saveBar() {
  return `<div class="bar" role="alert">${ic("alert", "s")}<div class="msg">没能保存最近的改动
    <small>输入仍保留在下方。保存成功前，关闭、切换和打开原文暂不可用。</small></div>
    <button class="btn" data-act="discard">放弃改动</button>
    <button class="btn pri" data-act="retry-save">重试保存</button></div>`;
}
function skeleton() {
  const line = w => `<div class="sk" style="height:14px;width:${w}%;margin-top:14px"></div>`;
  return `<div class="sk" style="height:30px;width:58%"></div>${line(96)}${line(92)}${line(70)}${line(88)}`;
}
function stateBlock(icon, title, desc, actions) {
  return `<div class="state" role="status"><div class="st-t">${ic(icon)}${title}</div><div class="st-d">${desc}</div><div class="row">${actions}</div></div>`;
}

function mainBody(r) {
  if (S.status === "loading") return skeleton();
  const t = `<h2 class="ttl">${esc(r.title)}</h2>`;
  const sum = S.narrow ? summary(r) : "";
  if (S.status === "readError")
    return (
      t +
      sum +
      stateBlock(
        "alert",
        "没能读取正文",
        "可能是数据库连接暂时中断。字段仍按查询结果显示。",
        `<button class="btn pri" data-act="retry-read">${ic("refresh", "s")}重新读取</button>`
      )
    );
  if (S.status === "deleted")
    return (
      t +
      sum +
      stateBlock(
        "trash",
        "来源已被删除",
        "这条结果对应的正文已不存在，编辑器已关闭，不会再写入。",
        `${neighbor(1) ? '<button class="btn" data-act="next">下一条</button>' : ""}<button class="btn" data-act="close">关闭</button>`
      )
    );
  const err = S.status === "saveError";
  if (r.kind === "diary") return t + sum + diaryBody(r, err);
  return t + sum + (err ? saveBar() : "") + editor(r, "main", r.body, "写点什么…");
}
function diaryBody(r, err) {
  const errAt = Math.min(1, r.segments.length - 1);
  const segs = r.segments
    .map(
      (
        s,
        i
      ) => `<section class="seg${err && i === errAt ? " err" : ""}" aria-label="${s.time} 的段落">
      <div class="seg-time">${s.time}</div>${err && i === errAt ? saveBar() : ""}
      ${editor(r, "seg" + i, s.body, "这一段还是空的")}</section>`
    )
    .join("");
  const of =
    r.diary === "segment"
      ? `<div class="seg-of">第 ${r.segmentIndex + 1} 段，共 ${r.segmentTotal} 段 ·
         <button class="lnk" data-act="src" ${locked() ? "disabled" : ""}>查看整篇 ${ic("ext", "xs")}</button></div>`
      : "";
  return of + segs;
}

function contentDialog(r) {
  const showRail = !S.narrow && S.status !== "loading";
  return `<div class="scrim" data-act="scrim"><div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(r.title)}">
    ${header(r)}<div class="db"><div class="main">${mainBody(r)}</div>${showRail ? rail(r) : S.narrow ? "" : "<aside class='rail'></aside>"}</div>
  </div></div>`;
}
function fieldsDialog(r) {
  return `<div class="scrim" data-act="scrim"><div class="dlg fields" role="dialog" aria-modal="true" aria-label="${esc(r.title)}">
    ${header(r)}<div class="db"><div class="main"><h2 class="ttl">${esc(r.title)}</h2>
    <div class="props">${propRows(fieldList(r).filter(f => f[0] !== "来源"))}</div></div></div></div></div>`;
}

function taskField(icon, k, v, editable) {
  const tag = editable ? "button" : "span";
  return `<div class="fld"><span class="k">${ic(icon, "s")}${k}</span><${tag} class="v${v ? "" : " empty"}"${
    editable ? ` aria-label="${k}：${v || "空"}"` : ""
  }>${v || "空"}</${tag}></div>`;
}
function queryFields(r) {
  return `<div class="sec"><button class="sec-h" data-act="qf" aria-expanded="${S.qfOpen}">
    ${ic(S.qfOpen ? "down" : "chevr", "xs")}${ic("lock", "xs")}查询字段 · 只读 · ${fieldList(r).length} 个</button>
    ${S.qfOpen ? `<div class="ctx">${propRows(fieldList(r))}</div>` : ""}</div>`;
}
function taskDrawer(r) {
  const t = r.task;
  const k = KIND[r.kind];
  const done = !!S.done[r.id];
  const v = visible();
  const gone = S.goneId === r.id;
  const titleEditable = t.type !== "doc";
  const srcLabel = t.type === "doc" ? "在原文中定位" : "在待办中打开";
  let fields = "";
  if (t.type === "todo")
    fields = `${taskField("folder", "分组", `<span class="gdot" style="background:${t.groupColor}"></span>${t.group}`, true)}
      ${taskField("flag", "优先级", t.priority, true)}${taskField("date", "截止", t.due, true)}
      ${taskField("bell", "提醒", t.reminder, true)}${taskField("repeat", "重复", "", true)}`;
  else if (t.type === "doc")
    fields = `${taskField("doc", "所在文档", `<button class="lnk" data-act="src">${esc(r.source)} ${ic("ext", "xs")}</button>`, false)}
      ${taskField("date", "截止", t.due, true)}${taskField("folder", "分组", `<span class="gdot" style="background:${t.groupColor}"></span>${t.group}`, true)}
      ${taskField("bell", "提醒", t.reminder, true)}`;
  else
    fields = `${taskField("repeat", "规则", t.rule, true)}${taskField("signal", "连续", `${t.streak} 天`, false)}
      ${taskField("bell", "提醒", t.reminder, true)}${taskField("folder", "分组", `<span class="gdot" style="background:${t.groupColor}"></span>${t.group}`, true)}`;
  const extra =
    t.type === "todo"
      ? `<div class="sec"><div class="sec-h">子任务 · ${t.subtasks.filter(s => s.done).length}/${t.subtasks.length}</div>
        ${t.subtasks.map(s => `<div class="sub${s.done ? " done" : ""}"><span class="ck${s.done ? " on" : ""}">${s.done ? ic("check", "xs") : ""}</span><span>${s.t}</span></div>`).join("")}</div>
        <div class="sec"><div class="sec-h">描述</div><div class="desc" contenteditable="true" aria-label="描述">${esc(t.desc)}</div></div>`
      : t.type === "doc"
        ? `<div class="sec"><div class="sec-h">原文上下文</div><div class="ctx">${t.context
            .map(
              c =>
                `<div class="sub${c.done ? " done" : ""}${c.cur ? " cur" : ""}" style="padding-left:${c.depth * 20}px"><span class="ck${c.done ? " on" : ""}">${c.done ? ic("check", "xs") : ""}</span><span>${c.t}</span></div>`
            )
            .join("")}</div></div>`
        : "";
  return `<aside class="drawer" role="dialog" aria-label="${esc(r.title)}">
    <div class="dr-h"><button class="crumb-btn" data-act="src" aria-label="${srcLabel}">${ic(k.icon, "s")}<span>${k.label}</span>
      <span class="sep">·</span><span class="st">${esc(r.source)}</span><span class="go">${ic("ext", "xs")}</span></button>
      <span class="sp"></span>${gone ? '<span class="pos gone">不在结果中</span>' : `<span class="pos">${v.indexOf(r.id) + 1} / ${v.length}</span>`}
      <button class="ib" data-act="prev" aria-label="上一条（K）" ${neighbor(-1) ? "" : "disabled"}>${ic("up")}</button>
      <button class="ib" data-act="next" aria-label="下一条（J）" ${neighbor(1) ? "" : "disabled"}>${ic("down")}</button>
      <button class="ib" data-act="more" aria-label="更多操作">${ic("dots")}</button>
      <button class="ib" data-act="close" aria-label="关闭（Esc）">${ic("x")}</button></div>
    <div class="dr-b">
      <div class="tk-t"><button class="ck${t.type === "recurring" ? " round" : ""}${done ? " on" : ""}" data-act="check" aria-pressed="${done}" aria-label="完成${t.type === "recurring" ? "这一次" : ""}">${done ? ic("check", "xs") : ""}</button>
        <div class="tk-title" contenteditable="${titleEditable}" aria-label="标题">${esc(r.title)}</div></div>
      ${t.type === "doc" ? `<div class="ro-note">${ic("lock", "xs")}标题随原文，去原文修改</div>` : ""}
      ${t.type === "recurring" ? `<div class="occ">${ic("date", "xs")}这一次：${t.occurrence}</div>` : ""}
      <div class="sec">${fields}</div>${extra}${queryFields(r)}
    </div></aside>`;
}

function render() {
  document.documentElement.dataset.mode = S.mode;
  const f = $("#frame");
  f.classList.toggle("narrow", S.narrow);
  const r = S.openId && byId(S.openId);
  let layer = "";
  if (r)
    layer = r.target === "task" ? taskDrawer(r) : r.target ? contentDialog(r) : fieldsDialog(r);
  f.innerHTML = `<div class="qp">${renderTable()}</div>${layer}${S.toast ? `<div class="toast">${S.toast}</div>` : ""}`;
  renderCtrl();
  renderCaption();
}
let toastTimer;
function toast(msg) {
  S.toast = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ((S.toast = ""), render()), 2200);
  render();
}
function open(id) {
  if (locked()) return toast(LOCK_WHY);
  // 切换不重置模拟状态以外的会话；模拟状态只演示在当前行
  if (id !== S.openId) {
    S.status = "ok";
    S.sumOpen = false;
    S.qfOpen = false;
  }
  S.openId = id;
  render();
}
function close() {
  if (locked()) return toast(LOCK_WHY);
  S.openId = null;
  S.status = "ok";
  render();
}
function openSource() {
  if (locked()) return toast(LOCK_WHY);
  const r = byId(S.openId);
  const where =
    r.task?.type === "doc"
      ? "原文，并定位到这条任务"
      : r.task
        ? "待办页，并选中这条待办"
        : `「${r.source}」`;
  toast(`演示：会关闭详情并打开${where}`);
}
function setState(k) {
  if (k === "left") {
    S.goneId = S.goneId === S.openId ? null : S.openId;
    return render();
  }
  S.status = k;
  render();
  if (k === "loading")
    setTimeout(() => S.status === "loading" && ((S.status = "ok"), render()), 1400);
}

document.addEventListener("click", e => {
  const el = e.target.closest(
    "[data-open],[data-scene],[data-state],[data-w],[data-m],[data-act],[data-src]"
  );
  if (!el || el.disabled) {
    if (e.target.closest("[disabled]") && locked()) toast(LOCK_WHY);
    return;
  }
  const d = el.dataset;
  if (d.open) return open(d.open);
  if (d.scene) return S.openId === d.scene ? close() : open(d.scene);
  if (d.state) return setState(d.state);
  if (d.w) return ((S.narrow = d.w === "narrow"), render());
  if (d.m) return ((S.mode = d.m), render());
  if (d.src) return toast(`演示：会打开「${byId(d.src).source}」`);
  act(d.act, e);
});

function act(a, e) {
  switch (a) {
    case "scrim":
      if (e.target === e.target.closest(".scrim")) close();
      return;
    case "close":
      return close();
    case "prev":
    case "next": {
      const id = neighbor(a === "prev" ? -1 : 1);
      return id && open(id);
    }
    case "src":
      return openSource();
    case "sum":
      return ((S.sumOpen = !S.sumOpen), render());
    case "qf":
      return ((S.qfOpen = !S.qfOpen), render());
    case "check":
      S.done[S.openId] = !S.done[S.openId];
      return byId(S.openId).task.type === "recurring" && S.done[S.openId]
        ? toast(`只完成了 ${byId(S.openId).task.occurrence} 这一次`)
        : render();
    case "more": {
      const t = byId(S.openId).task;
      const items =
        t.type === "doc"
          ? [
              ["promote", "转为独立待办"],
              ["eyeoff", "不再从此文档收集"],
            ]
          : [
              ["focus", "专注这件事"],
              ["trash", "删除", "dng"],
            ];
      const b = e.target.closest("button").getBoundingClientRect();
      const fr = $("#frame").getBoundingClientRect();
      const m = document.createElement("div");
      m.className = "menu";
      m.style.cssText = `top:${b.bottom - fr.top + 4}px;right:${fr.right - b.right}px`;
      m.innerHTML = items
        .map(
          ([i, l, c]) =>
            `<button class="${c || ""}" data-act="menu-item">${ic(i, "s")}${l}</button>`
        )
        .join("");
      $("#frame").appendChild(m);
      setTimeout(() => document.addEventListener("click", () => m.remove(), { once: true }));
      return;
    }
    case "menu-item":
      return toast("演示：沿用待办抽屉里的同名操作");
    case "retry-save":
      S.status = "ok";
      return toast("已保存");
    case "discard":
      Object.keys(S.edits)
        .filter(k => k.startsWith(S.openId + ":"))
        .forEach(k => delete S.edits[k]);
      S.status = "ok";
      return render();
    case "retry-read":
      return setState("loading");
    case "resort":
      // 重排和刷新只改顺序；打开的行与编辑内容保持不变
      S.order = [...S.order].sort(() => Math.random() - 0.5);
      return toast("结果已刷新，正在编辑的内容保持不变");
    case "switchdb":
      if (locked()) return toast(LOCK_WHY);
      S.openId = null;
      S.status = "ok";
      S.edits = {};
      return toast("已切换数据库：详情关闭，正文会话已释放");
  }
}

document.addEventListener("input", e => {
  const k = e.target.dataset?.ek;
  if (k) S.edits[k] = e.target.innerHTML;
});
document.addEventListener("focusin", e => {
  document.querySelectorAll(".seg.focus").forEach(s => s.classList.remove("focus"));
  e.target.closest(".seg")?.classList.add("focus");
});
document.addEventListener("keydown", e => {
  if (!S.openId) return;
  const typing = e.target.isContentEditable || /INPUT|TEXTAREA/.test(e.target.tagName);
  if (e.key === "Escape") {
    if (typing) return e.target.blur();
    return close();
  }
  if (typing) return;
  if (e.key === "j" || e.key === "k") act(e.key === "j" ? "next" : "prev", e);
});

render();

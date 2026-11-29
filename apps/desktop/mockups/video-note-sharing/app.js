import { mockBar, sidebar, titlebar, thread, composer, icons } from "../chat/shared.js?v=3";
import { frameSvg } from "../video-note/vn.js?v=3";
import { VIDEOS, REFS, STATES, refById, fmt } from "./data.js?v=1";

/* ── 状态 ── */
const q = new URLSearchParams(location.search);
const S = {
  scene: q.get("scene") || "add", // add 视频页 / doc 文章 / delete 删除
  winW: 1440,
  chat: false, // 右栏里已开着 AI 对话
  fail: "ok",
  busy: null, // 正在执行的恢复动作
  failErr: "", // 重试后仍失败的原因
  dl: 0, // 下载进度
  note: 0, // 视频页当前笔记
  notes: [
    { title: "反向传播笔记", card: false, article: false, projects: [] },
    { title: "", card: false, article: false, projects: [] },
  ],
  menu: false,
  titleIn: null, // 需要先起标题的添加动作
  dlg: null,
  pickDir: "ch3",
  now: 462,
  playing: true, // 视频页播放器
  dock: null, // { v, t, from, playing }
  ctx: false,
  first: true,
  sel: null,
  hover: null,
  deleted: false,
  removedNote: false,
};
S.notes[0].article = q.get("scene") === "doc";

const win = document.getElementById("win");
let toastTimer = 0;
let hoverTimer = 0;

mockBar(
  "",
  `<span class="seg" id="scenes">${[
    ["add", "① 添加入口"],
    ["doc", "② 文章里的视频引用"],
    ["delete", "③ 删除"],
  ]
    .map(([k, n]) => `<button class="mb-btn" data-scene="${k}">${n}</button>`)
    .join("")}</span>
  <label>来源状态 <select id="mb-fail">${Object.entries(STATES)
    .map(([k, s]) => `<option value="${k}">${s.label}</option>`)
    .join("")}</select></label>
  <label><input type="checkbox" id="mb-chat" /> 右栏已开对话</label>`
);
document.querySelectorAll(".mock-bar > a").forEach(a => a.remove());
document.querySelector(".mock-bar > b").textContent = "视频笔记共用正文 · 样板间";
document.querySelector("#mb-anno").remove();
document.getElementById("scenes").onclick = e => {
  const k = e.target.dataset?.scene;
  if (k) setScene(k);
};
document.getElementById("mb-chat").onchange = e => {
  S.chat = e.target.checked;
  render();
};
document.getElementById("mb-fail").onchange = e => setFail(e.target.value);

function setScene(k) {
  S.scene = k;
  S.menu = false;
  S.titleIn = null;
  S.dlg = null;
  S.dock = null;
  S.ctx = false;
  if (k === "doc") S.notes[0].article = true;
  if (k === "delete") {
    S.notes[0].article = true;
    S.dlg = { kind: "delNote" };
  }
  render();
}

/* 切换来源状态：在文章里打开出问题那个视频的预览，方便直接看到画面位置的面板 */
function setFail(k) {
  S.fail = k;
  S.busy = null;
  S.failErr = "";
  S.deleted = k === "deleted";
  if (S.scene !== "doc") S.scene = "doc";
  S.notes[0].article = true;
  const st = STATES[k];
  if (st.v) {
    const ref = REFS.find(r => r.v === st.v);
    S.dock = { v: st.v, t: ref.t, from: ref.id, playing: false };
  } else S.dock = null;
  if (k === "shot") S.sel = null;
  render();
}

/* ── 工具 ── */
const pct = (t, v) => (t / VIDEOS[v].dur) * 100;
const videoCount = new Set(REFS.filter(r => r.v).map(r => r.v)).size;
const failOf = v => (S.fail !== "ok" && STATES[S.fail].v === v ? STATES[S.fail] : null);

function toast(text, act = "") {
  clearTimeout(toastTimer);
  win.querySelector(".toast")?.remove();
  win.insertAdjacentHTML(
    "beforeend",
    `<div class="toast ${act ? "" : "solo"}">${text}${act}</div>`
  );
  toastTimer = setTimeout(() => win.querySelector(".toast")?.remove(), act ? 4200 : 2400);
}

/* 时间戳胶囊：一篇文档引用 ≥2 个视频时加来源色点；悬停卡挂在胶囊里绝对定位，不推开正文 */
function ts(ref, { dot = videoCount > 1 } = {}) {
  const v = ref.v && VIDEOS[ref.v];
  const dim = ref.legacy || (v && failOf(ref.v)?.dim);
  const label = ref.legacy ? `${fmt(ref.t)}，未关联来源` : `预览 ${v.title} ${fmt(ref.t)}`;
  return `<span class="ts ${dim ? "dim" : ""} ${S.dock?.from === ref.id ? "on" : ""}" tabindex="0" role="button"
    aria-label="${label}" data-ref="${ref.id}">${
      dot && v
        ? `<span class="dot" style="background:${v.dot}"></span>`
        : `<i data-lucide="play"></i>`
    }${fmt(ref.t)}</span>`;
}

function hoverCard(ref) {
  if (ref.legacy)
    return `<div class="hc"><div class="bd"><div class="t">${fmt(ref.t)}</div>
      <div class="st" style="color:var(--ink-3)"><i data-lucide="unlink"></i>这个时间戳没有记录来源视频</div>
      <div class="m" style="margin-top:4px">旧版本插入、且无法从所在笔记推断来源。只显示时间，不猜测。</div></div><div class="acts"></div></div>`;
  const v = VIDEOS[ref.v];
  const f = failOf(ref.v);
  // 悬停只读本地已知信息：有预览图才显示画面，不取帧、不联网
  return `<div class="hc">
    ${ref.preview ? `<div class="vn-frame">${frameSvg()}</div>` : ""}
    <div class="bd">
      <div class="t">${v.title}</div>
      <div class="m"><i data-lucide="${v.icon}"></i>${v.kind} · ${fmt(ref.t)}</div>
      ${f?.line ? `<div class="st"><i data-lucide="${f.icon}"></i>${f.line}</div>` : ""}
    </div>
    <div class="acts">
      <button class="btn" data-act="preview" data-ref="${ref.id}"><i data-lucide="panel-right"></i>预览<span class="k">↵</span></button>
      ${S.deleted && ref.v === "v1" ? "" : `<button class="btn" data-act="openPage" data-ref="${ref.id}"><i data-lucide="arrow-up-right"></i>在视频页打开</button>`}
    </div></div>`;
}

function shotBlock() {
  const r = refById("s1");
  const missing = S.fail === "shot";
  const canRecapture = !S.deleted;
  return `<div class="shot">
    ${
      missing
        ? `<div class="miss"><i data-lucide="image-off"></i>截图文件缺失 · ${fmt(r.t)}
            ${canRecapture ? `<button class="btn line" data-act="recapture" style="height:26px;margin-top:4px">重新截取</button>` : ""}</div>`
        : `<div class="img ${S.sel === "s1" ? "sel" : ""}" tabindex="0" role="img" aria-label="视频截图 ${fmt(r.t)}" data-act="selShot"><div class="vn-frame">${frameSvg({ formula: true })}</div></div>`
    }
    <div class="src">${ts(r)}<span>${VIDEOS.v1.title}</span></div>
    <div class="cap ph">添加说明…</div>
  </div>`;
}

function ctxPop() {
  const n = S.notes[0];
  return `<div class="ctx-pop">
    <div class="sh">也出现在</div>
    ${
      S.removedNote
        ? ""
        : `<div class="row" data-act="gotoVideo"><i data-lucide="clapperboard"></i><div>${VIDEOS.v1.title}<small>视频笔记 · ${n.title || "未命名笔记"}</small></div></div>`
    }
    ${n.card ? `<div class="row"><i data-lucide="layers"></i><div>卡片<small>卡片库</small></div></div>` : ""}
    ${n.projects.map(p => `<div class="row"><i data-lucide="folder-kanban"></i><div>${n.title}<small>项目文档 · ${p}</small></div></div>`).join("")}
    <div class="sh" style="margin-top:4px">引用的视频</div>
    ${["v1", "v2", "v3"]
      .map(
        k =>
          `<div class="row"><span class="dot" style="width:8px;height:8px;border-radius:50%;background:${VIDEOS[k].dot};flex:none;margin:0 3px"></span><div>${VIDEOS[k].title}<small>${VIDEOS[k].kind} · ${REFS.filter(r => r.v === k).length} 处</small></div></div>`
      )
      .join("")}
    <div class="foot">这些位置共用同一篇正文，任一处修改都会同步。</div>
  </div>`;
}

function docPage() {
  const n = S.notes[0];
  const R = refById;
  return `<section class="paper" style="flex:1;display:flex;min-width:0"><div class="doc" id="doc"><div class="doc-inner" id="docInner">
    <h1><input class="ttl" value="${n.title}" data-title aria-label="标题" /></h1>
    <div class="meta">
      <span>文章 · 今天 10:32 编辑</span>
      <span class="ctx-badge ${S.ctx ? "on" : ""}" data-act="ctx" tabindex="0" role="button" aria-expanded="${S.ctx}"><i data-lucide="waypoints"></i>${S.removedNote ? 1 : 2} 处关联</span>
      <span style="flex:1"></span>
      <button class="ib" data-act="askDelArticle" aria-label="删除文章（示意：实际在文章更多菜单里）"><i data-lucide="trash-2"></i></button>
      ${S.ctx ? ctxPop() : ""}
    </div>
    ${
      S.first
        ? `<div class="first"><i data-lucide="link-2"></i><span>这篇文章与视频笔记「${n.title}」共用正文，任一处修改都会同步。时间戳可以预览视频，来源都列在「${S.removedNote ? 1 : 2} 处关联」里。</span><span class="sp"></span><button class="btn" data-act="first">知道了</button></div>`
        : ""
    }
    <h3>核心直觉</h3>
    <p>${ts(R("r1"))}梯度下降就是沿着<b>负梯度</b>方向走；梯度每一项的大小 = 代价对这个参数有多敏感。</p>
    <p>${ts(R("r2"))}让一个神经元变亮，只有三条路：</p>
    <ul><li>加偏置 b</li><li>加权重 w——效果和上一层那个神经元<b>有多亮</b>成正比</li><li>改上一层的激活值 a（这一步就是「往回传」）</li></ul>
    <blockquote>${ts(R("r3"))}把所有输出神经元的期望加在一起，就得到了我们对倒数第二层的「期望改变」。</blockquote>
    <h3>链式法则</h3>
    ${shotBlock()}
    <p>CS231n 用计算图讲的是同一件事 ${ts(R("r4"))}：每个节点只管自己的局部梯度，沿路径相乘再加总。</p>
    <p>Karpathy 的 micrograd 里，${ts(R("r5"))} <code>backward()</code> 先做拓扑排序，再按逆序调用每个节点的 <code>_backward</code>。</p>
    <h3>疑问</h3>
    <p class="old">${ts(R("r6"))}早期笔记：为什么把期望<b>加总</b>而不是取平均？</p>
  </div></div></section>`;
}

/* ── 右栏：视频预览 ── */
function dockPlayer(d) {
  const v = VIDEOS[d.v];
  const refs = REFS.filter(r => r.v === d.v);
  return `<div class="vn-player">
    <div class="vn-frame">${frameSvg({ formula: d.t > 700 && d.t < 800 })}</div>
    <div class="vn-bar">
      <div class="vn-seek"><i class="seg part" style="left:0;width:100%;--p:${pct(d.t, d.v)}%"></i><i class="knob" style="left:${pct(d.t, d.v)}%"></i></div>
      ${refs
        .map(
          r =>
            `<span class="vn-mark doc ${r.id === d.from ? "on" : ""}" style="left:${pct(r.t, d.v)}%" data-act="jump" data-ref="${r.id}" title="本文 ${fmt(r.t)} · ${r.ctx}"></span>`
        )
        .join("")}
      <button class="play" data-act="play" id="dockPlay" aria-label="${d.playing ? "暂停" : "播放"}（空格）"><i data-lucide="${d.playing ? "pause" : "play"}"></i></button>
      <span class="tc num">${fmt(d.t)} <em>/ ${fmt(v.dur)}</em></span>
      <span class="sp2" style="flex:1"></span>
      <button class="rate">1×</button>
      <button class="ib opt" aria-label="音量"><i data-lucide="volume-2"></i></button>
      <button class="ib" aria-label="全屏"><i data-lucide="maximize"></i></button>
    </div></div>`;
}

function unavailPanel(st, v) {
  const busy = S.busy;
  if (busy === "download")
    return `<div class="vn-player"><div class="unavail"><div class="icon"><i data-lucide="hard-drive-download"></i></div>
      <b>正在下载 · ${S.dl}%</b><span class="prog"><i style="width:${S.dl}%"></i></span>
      <span>可以关掉右栏，下载在后台继续</span>
      <div class="row"><button class="btn line" data-act="cancelDl">取消</button></div></div></div>`;
  const acts = st.acts
    .filter(([a]) => !(a === "origin" && !v.url))
    .map(
      ([a, label, pri]) =>
        `<button class="btn ${pri ? "primary" : "line"}" data-act="fix" data-fix="${a}" ${busy ? "disabled" : ""}>${busy === a ? (a === "retry" ? "重试中…" : "处理中…") : label}</button>`
    )
    .join("");
  return `<div class="vn-player"><div class="unavail" role="status">
    <div class="icon ${st.spin ? "spin" : ""}"><i data-lucide="${st.icon}"></i></div>
    <b>${st.title}</b><span>${st.desc}</span>
    ${S.failErr ? `<span class="err">${S.failErr}</span>` : ""}
    ${acts ? `<div class="row">${acts}</div>` : ""}
  </div></div>`;
}

function dockView() {
  const d = S.dock;
  const v = VIDEOS[d.v];
  const st = failOf(d.v);
  const refs = REFS.filter(r => r.v === d.v);
  const head = `
    ${S.chat ? `<button class="dock-back" data-act="close"><i data-lucide="chevron-left"></i>对话</button>` : ""}
    <div class="dock-title"><b>${v.title}</b>
      <small><i data-lucide="${v.icon}"></i>${v.kind}${S.deleted && d.v === "v1" ? " · 已删除" : ""} · 来自《${S.notes[0].title || "未命名"}》</small></div>
    ${S.deleted && d.v === "v1" ? "" : `<button class="ib" data-act="openPage" aria-label="在视频页打开"><i data-lucide="arrow-up-right"></i></button>`}
    <button class="ib" aria-label="放大"><i data-lucide="maximize-2"></i></button>
    <button class="ib" data-act="close" aria-label="关闭右栏（Esc）"><i data-lucide="x"></i></button>`;
  return `<aside class="paper dock" id="dock" aria-label="视频预览">
    <div class="dock-head">${head}</div>
    <div class="dock-body">
      ${st && S.busy !== "ok" ? unavailPanel(st, v) : dockPlayer(d)}
      <div class="reflist"><div class="sh">本文中的这段视频 · ${refs.length} 处</div>
        ${refs
          .map(
            r =>
              `<div class="r ${r.id === d.from ? "on" : ""}" data-act="jump" data-ref="${r.id}" tabindex="0" role="button"><span class="tm">${fmt(r.t)}</span><span>${r.ctx}</span></div>`
          )
          .join("")}
      </div>
      <div class="dock-foot">点时间或进度条下的小点：视频跳到那里，正文滚到那条引用。${S.chat ? "关闭或「返回 对话」回到刚才的会话。" : ""}</div>
    </div></aside>`;
}

function chatDock() {
  return `<aside class="paper dock" id="dock" aria-label="AI 对话">
    <div class="dock-head"><div class="dock-title"><b>反向传播里的「期望改变」</b><small>AI 对话</small></div>
      <button class="ib" data-act="closeChat" aria-label="关闭右栏"><i data-lucide="x"></i></button></div>
    <div class="dock-body" style="padding:0"><div class="thread" style="flex:1">${thread({ maxW: 400, compact: true, streaming: false })}</div>${composer({ compact: true, ctx: false })}</div>
  </aside>`;
}

/* ── 视频页（项目里的视频笔记） ── */
const noteTitle = n => n.title || "未命名笔记";

function shareMenu() {
  const n = S.notes[S.note];
  if (S.titleIn)
    return `<div class="menu share" role="dialog" aria-label="先起个标题">
      <div class="title-in"><label>${S.titleIn === "article" ? "文章" : "项目文档"}需要标题，也会成为这篇笔记的标题</label>
        <input id="titleIn" value="${VIDEOS.v1.title.split("｜")[1]} · 笔记" />
        <div class="row"><button class="btn" data-act="titleCancel">取消</button><button class="btn primary" data-act="titleOk">${S.titleIn === "article" ? "添加为文章" : "下一步"}</button></div></div></div>`;
  const row = (icon, label, act, meta = "") =>
    `<div class="mi" data-act="${act}" tabindex="0" role="menuitem"><i data-lucide="${icon}"></i><span class="ent">${label}</span>${meta ? `<span class="meta">${meta}</span>` : ""}</div>`;
  return `<div class="menu share" role="menu" aria-label="笔记「${noteTitle(n)}」">
    <div class="mh">在别处使用</div>
    <div class="mh hint">与这篇视频笔记共用正文，任一处修改都会同步</div>
    ${n.card ? row("layers", "打开卡片", "openCard", "已添加") : row("layers", "添加为卡片", "addCard")}
    ${n.article ? row("file-text", `打开文章《${noteTitle(n)}》`, "openArticle", "已添加") : row("file-text", "添加为文章", "addArticle")}
    ${n.projects.map(p => row("folder-kanban", `打开 · ${p}`, "openProject")).join("")}
    ${row("folder-plus", n.projects.length ? "再添加到其他项目…" : "添加到项目…", "addProject")}
    <div class="line"></div>
    <div class="mi danger" data-act="askDel" tabindex="0" role="menuitem"><i data-lucide="trash-2"></i>删除这篇笔记</div>
  </div>`;
}

function videoPage() {
  const notes = S.notes.map((n, i) => ({ n, i })).filter(({ i }) => !(i === 0 && S.removedNote));
  const n = S.notes[S.note];
  const tsNote = id => {
    const r = refById(id);
    return `<span class="ts" tabindex="0" role="button" data-seek="${r.t}" aria-label="跳到 ${fmt(r.t)}"><i data-lucide="play"></i>${fmt(r.t)}</span>`;
  };
  const doc =
    S.note === 0
      ? `<h1><input class="ttl" value="${n.title}" data-title placeholder="未命名笔记" aria-label="笔记标题" /></h1>
        <h3>核心直觉</h3>
        <p>${tsNote("r1")}梯度下降就是沿着<b>负梯度</b>方向走。</p>
        <p>${tsNote("r2")}让一个神经元变亮，只有三条路：</p>
        <ul><li>加偏置 b</li><li>加权重 w</li><li>改上一层的激活值 a</li></ul>
        <blockquote>${tsNote("r3")}把所有输出神经元的期望加在一起……</blockquote>`
      : `<h1><input class="ttl" value="${n.title}" data-title placeholder="未命名笔记" aria-label="笔记标题" /></h1>
        <p>${tsNote("q1")}σ′(z) 在两端接近 0，层数一多梯度就被一路乘小。</p>`;
  return `<section class="paper vn-paper" style="flex-direction:column">
    <div class="vn-head"><i data-lucide="clapperboard"></i><span class="t">${VIDEOS.v1.title}</span><span class="m">B 站 · ${fmt(VIDEOS.v1.dur)} · 已转录</span><span class="sp"></span>
      <button class="ib" data-act="askDelVideo" aria-label="删除视频（示意：实际在视频条目的更多菜单里）"><i data-lucide="trash-2"></i></button></div>
    <div class="vn-stage">
      <div class="vn-left">${mainPlayer()}
        <div class="vn-hint">笔记里的时间戳与当前播放器同源：点击直接跳转，保持${S.playing ? "播放" : "暂停"}状态，不打开右栏。</div></div>
      <div class="vn-right">
        <div class="vn-nhead">
          ${notes.map(({ n: x, i }) => `<button class="vn-tab ${i === S.note ? "on" : ""}" data-act="tab" data-i="${i}">${noteTitle(x)}</button>`).join("")}
          <button class="vn-tab add" aria-label="新建笔记"><i data-lucide="plus"></i></button>
          <span class="sp"></span>
          <button class="tool" aria-label="插入当前时间戳"><i data-lucide="clock-3"></i><span class="lb">时间戳</span></button>
          <button class="tool" aria-label="截取当前帧"><i data-lucide="camera"></i><span class="lb">截帧</span></button>
          <button class="ib ${S.menu ? "on" : ""}" data-act="menu" id="menuBtn" aria-haspopup="menu" aria-expanded="${S.menu}" aria-label="这篇笔记的操作"><i data-lucide="more-horizontal"></i></button>
        </div>
        ${S.menu ? shareMenu() : ""}
        <div class="vn-scroll"><div class="vn-doc">${doc}</div></div>
      </div>
    </div></section>`;
}

function mainPlayer() {
  const v = VIDEOS.v1;
  return `<div class="vn-player">
    <div class="vn-frame">${frameSvg({ formula: S.now > 700 && S.now < 800 })}</div>
    <div class="vn-bar">
      <div class="vn-seek"><i class="seg part" style="left:0;width:100%;--p:${pct(S.now, "v1")}%"></i><i class="knob" style="left:${pct(S.now, "v1")}%"></i></div>
      <button class="play" data-act="mainPlay" aria-label="${S.playing ? "暂停" : "播放"}"><i data-lucide="${S.playing ? "pause" : "play"}"></i></button>
      <span class="tc num">${fmt(S.now)} <em>/ ${fmt(v.dur)}</em></span><span class="sp2" style="flex:1"></span>
      <button class="rate">1.25×</button><button class="ib" aria-label="全屏"><i data-lucide="maximize"></i></button>
    </div></div>`;
}

/* ── 对话框 ── */
function projectDlg() {
  const dirs = [
    ["proj", "深度学习入门", 0, "folder-kanban"],
    ["ch2", "第 2 章 · 梯度下降", 1, "folder"],
    ["ch3", "第 3 章 · 反向传播", 1, "folder"],
    ["ch3a", "习题", 2, "folder"],
    ["p2", "读书会 · 2026 秋", 0, "folder-kanban"],
  ];
  return `<div class="scrim"><div class="dlg" role="dialog" aria-label="添加到项目">
    <h4>添加「${noteTitle(S.notes[S.note])}」到项目</h4>
    <div class="sub">选择项目和目录。项目文档与这篇笔记共用正文，标题也保持一致。</div>
    <div class="tree">${dirs
      .map(
        ([k, t, lv, ic]) =>
          `<div class="n lv${lv} ${S.pickDir === k ? "on" : ""}" data-act="pick" data-k="${k}" tabindex="0"><i data-lucide="${ic}"></i>${t}${k === "proj" ? "<em>视频所在项目</em>" : ""}</div>`
      )
      .join("")}</div>
    <div class="ft"><span class="note">默认放在视频所在的项目</span><span class="sp"></span>
      <button class="btn" data-act="dlgCancel">取消</button><button class="btn primary" data-act="projOk">添加到这里</button></div>
  </div></div>`;
}

const DEL = {
  delNote: {
    h: "从视频中移除「反向传播笔记」？",
    body: `这篇笔记也是文章《反向传播笔记》。移除后：<ul><li>视频页不再显示这篇笔记，进度条上的标记一起消失</li><li>文章保留完整正文、时间戳和截图，时间戳仍能预览这个视频</li></ul>`,
    ok: "从视频中移除",
  },
  delArticle: {
    h: "删除文章《反向传播笔记》？",
    body: `视频笔记仍保留这篇正文，删除文章不会影响视频页。`,
    ok: "删除文章",
  },
  delVideo: {
    h: "删除视频「反向传播到底在做什么」？",
    body: `<ul><li>只属于这个视频的 1 篇笔记会一起删除</li><li>「反向传播笔记」也是一篇文章，会保留</li><li>另有 3 篇文档引用了这个视频：引用保留文字、时间和截图，标为「来源已删除」，不能再播放</li></ul>`,
    ok: "删除视频",
  },
};
function delDlg(kind) {
  const d = DEL[kind];
  return `<div class="scrim"><div class="dlg" role="alertdialog" aria-label="${d.h}">
    <h4>${d.h}</h4><div class="body">${d.body}</div>
    <div class="ft"><span class="sp"></span><button class="btn" data-act="dlgCancel">取消</button><button class="btn danger" data-act="delOk" data-kind="${kind}">${d.ok}</button></div>
  </div></div>`;
}

function lightbox() {
  return `<div class="scrim" data-act="dlgCancel"><div class="lb" role="dialog" aria-label="查看截图">
    <div class="vn-frame">${frameSvg({ formula: true })}</div>
    <div class="bar"><span>${VIDEOS.v1.title} · ${fmt(772)}</span><span class="sp"></span>
      <button class="btn" data-act="preview" data-ref="s1"><i data-lucide="play"></i>在视频中查看 ${fmt(772)}</button>
      <button class="ib" data-act="dlgCancel" aria-label="关闭"><i data-lucide="x"></i></button></div>
  </div></div>`;
}

/* ── 渲染 ── */
function crumb() {
  if (S.scene === "doc" || (S.scene === "delete" && S.dlg?.kind === "delArticle"))
    return `文章 <i data-lucide="chevron-right" style="width:13px"></i><b>${noteTitle(S.notes[0])}</b>`;
  return `项目 <i data-lucide="chevron-right" style="width:13px"></i>深度学习入门 <i data-lucide="chevron-right" style="width:13px"></i><b>反向传播到底在做什么</b>`;
}
const onDoc = () => S.scene === "doc" || (S.scene === "delete" && S.dlg?.kind === "delArticle");

function render() {
  const scroll = win.querySelector("#doc")?.scrollTop || 0;
  win.innerHTML = `
    ${sidebar(onDoc() ? "articles" : "")}
    <div class="col">
      ${titlebar(crumb(), `<button class="ib ${S.chat ? "on" : ""}" data-act="chat" aria-label="AI 对话（Ctrl J）"><i data-lucide="message-circle"></i></button>`)}
      <div class="main" id="main">${onDoc() ? docPage() : videoPage()}${S.dock ? dockView() : S.chat ? chatDock() : ""}</div>
    </div>
    ${S.dlg?.kind === "project" ? projectDlg() : S.dlg?.kind === "lightbox" ? lightbox() : S.dlg ? delDlg(S.dlg.kind) : ""}`;
  icons();
  const doc = win.querySelector("#doc");
  if (doc) doc.scrollTop = scroll;
  document
    .querySelectorAll("#scenes button")
    .forEach(b => b.classList.toggle("on", b.dataset.scene === S.scene));
  document.getElementById("mb-fail").value = S.fail;
  document.getElementById("mb-chat").checked = S.chat;
  layout();
}

/* 与 assistLayout 一致：主区不足 720 先收侧栏，仍不足 560 改为覆盖 */
function layout() {
  const d = win.querySelector("#dock");
  let collapsed = false,
    overlay = false;
  if (d) {
    let main = S.winW - 218 - 420 - 18;
    if (main < 720) {
      collapsed = true;
      main = S.winW - 58 - 420 - 18;
    }
    if (main < 560) overlay = true;
    d.classList.toggle("overlay", overlay);
  }
  win.classList.toggle("sb-c", collapsed);
}

/* ── 行为 ── */
let returnFocus = null;
function preview(id, viaKey) {
  const r = refById(id);
  if (r.legacy) return toast("这个时间戳没有记录来源视频，只能显示时间");
  returnFocus = id;
  S.dock = { v: r.v, t: r.t, from: id, playing: false };
  S.dlg = null;
  S.busy = null;
  S.failErr = "";
  render();
  if (viaKey) win.querySelector("#dockPlay, .unavail .btn")?.focus();
}
function closeDock() {
  S.dock = null;
  render();
  const el = returnFocus && win.querySelector(`.doc .ts[data-ref="${returnFocus}"]`);
  el?.focus({ preventScroll: true });
}
function jump(id) {
  const r = refById(id);
  S.dock.t = r.t;
  S.dock.from = id;
  render();
  const el = win.querySelector(`.doc .ts[data-ref="${id}"]`);
  if (el) {
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 700);
  }
}
function recover(msg) {
  S.fail = "ok";
  S.busy = null;
  S.failErr = "";
  if (S.dock) S.dock.playing = false;
  render();
  toast(msg);
}
let retries = 0;
function fix(a) {
  if (a === "origin") return toast(`在浏览器中打开 ${VIDEOS.v1.url}`);
  if (a === "plugins") {
    toast("已前往插件中心（示意）· 启用后这里自动恢复");
    return setTimeout(
      () => S.fail.startsWith("plugin") && recover("「B 站」插件已启用 · 视频已恢复"),
      1600
    );
  }
  if (a === "stream") return recover("在线播放中 · 未写入缓存");
  S.busy = a;
  S.failErr = "";
  render();
  if (a === "relink")
    return setTimeout(() => recover("已重新关联 lecture-04.mp4 · 3 篇文档里的引用一起恢复"), 900);
  if (a === "retry")
    return setTimeout(() => {
      if (retries++ % 2 === 0) {
        S.busy = null;
        S.failErr = `仍然失败：${S.fail === "pluginErr" ? "登录已失效" : "连接超时"} · 刚刚`;
        render();
      } else recover("已重新连接");
    }, 900);
  if (a === "download") {
    S.dl = 0;
    const tick = setInterval(() => {
      if (S.busy !== "download") return clearInterval(tick);
      S.dl = Math.min(100, S.dl + 17);
      if (S.dl >= 100) {
        clearInterval(tick);
        recover("下载完成 · 这个视频的所有引用都可以离线播放");
      } else render();
    }, 350);
  }
}
const openBtn = (act, label = "打开") => `<button data-act="${act}">${label}</button>`;
function addEntry(kind) {
  const n = S.notes[S.note];
  S.menu = false;
  S.titleIn = null;
  if (kind === "card") {
    n.card = true;
    render();
    return toast("已添加为卡片", openBtn("openCard"));
  }
  if (kind === "article") {
    n.article = true;
    render();
    return toast(`已添加为文章《${n.title}》`, openBtn("openArticle"));
  }
  S.dlg = { kind: "project" };
  render();
}

win.addEventListener("click", e => {
  const seek = e.target.closest("[data-seek]");
  if (seek) {
    S.now = +seek.dataset.seek;
    render();
    return toast(`跳到 ${fmt(S.now)} · ${S.playing ? "继续播放" : "保持暂停"}`);
  }
  const t = e.target.closest("[data-act],.doc .ts[data-ref]");
  if (!t) {
    if (S.menu && !e.target.closest(".menu")) ((S.menu = false), (S.titleIn = null), render());
    else if (S.ctx && !e.target.closest(".ctx-pop")) ((S.ctx = false), render());
    else if (S.sel) ((S.sel = null), render());
    return;
  }
  const act = t.dataset.act;
  if (!act) return preview(t.dataset.ref, false);
  const n = S.notes[S.note];
  switch (act) {
    case "preview":
      return preview(t.dataset.ref, false);
    case "close":
      return closeDock();
    case "chat":
      S.chat = !S.chat;
      return render();
    case "closeChat":
      S.chat = false;
      return render();
    case "play":
      S.dock.playing = !S.dock.playing;
      return render();
    case "mainPlay":
      S.playing = !S.playing;
      return render();
    case "jump":
      return jump(t.dataset.ref);
    case "fix":
      return fix(t.dataset.fix);
    case "cancelDl":
      S.busy = null;
      return render();
    case "recapture":
      S.fail = "ok";
      render();
      return toast(`已从 ${fmt(772)} 重新截取，只替换这一张`);
    case "selShot":
      if (S.sel === "s1" && e.detail >= 2) {
        S.dlg = { kind: "lightbox" };
        return render();
      }
      S.sel = "s1";
      render();
      return toast("单击选中，双击看大图；点下方时间预览视频");
    case "ctx":
      S.ctx = !S.ctx;
      return render();
    case "first":
      S.first = false;
      return render();
    case "gotoVideo":
    case "openPage":
      S.scene = "add";
      S.dock = null;
      S.ctx = false;
      S.note = 0;
      if (t.dataset.ref) S.now = refById(t.dataset.ref).t;
      else if (S.dock) S.now = S.dock.t;
      S.playing = false;
      render();
      return toast(`已打开视频页 · 选中「${noteTitle(S.notes[0])}」，暂停在 ${fmt(S.now)}`);
    case "tab":
      S.note = +t.dataset.i;
      S.menu = false;
      return render();
    case "menu":
      S.menu = !S.menu;
      S.titleIn = null;
      render();
      return S.menu && win.querySelector(".menu .mi")?.focus();
    case "addCard":
      return addEntry("card");
    case "addArticle":
    case "addProject": {
      const kind = act === "addArticle" ? "article" : "project";
      if (!n.title) {
        S.titleIn = kind;
        render();
        return win.querySelector("#titleIn")?.select();
      }
      return addEntry(kind);
    }
    case "titleOk":
      n.title = win.querySelector("#titleIn").value.trim() || "未命名笔记";
      return addEntry(S.titleIn);
    case "titleCancel":
      S.titleIn = null;
      return render();
    case "openCard":
      return toast("推入卡片详情（示意）· 返回后视频页位置不变");
    case "openProject":
      return toast("推入项目文档（示意）");
    case "openArticle":
      S.scene = "doc";
      S.menu = false;
      S.note = 0;
      return render();
    case "pick":
      S.pickDir = t.dataset.k;
      return render();
    case "projOk": {
      const name = {
        proj: "深度学习入门",
        ch2: "深度学习入门 / 第 2 章",
        ch3: "深度学习入门 / 第 3 章",
        ch3a: "深度学习入门 / 第 3 章 / 习题",
        p2: "读书会 · 2026 秋",
      }[S.pickDir];
      n.projects.push(name);
      S.dlg = null;
      render();
      return toast(`已添加到 ${name}`, openBtn("openProject"));
    }
    case "askDel":
      S.menu = false;
      S.dlg = { kind: n.article || n.card || n.projects.length ? "delNote" : "delVideo" };
      return render();
    case "dlgCancel":
      // 大图：点画面本身不关闭，点遮罩或关闭按钮才关
      if (t.classList.contains("scrim") && e.target.closest(".lb")) return;
      S.dlg = null;
      return render();
    case "askDelArticle":
      S.dlg = { kind: "delArticle" };
      return render();
    case "askDelVideo":
      S.dlg = { kind: "delVideo" };
      return render();
    case "delOk": {
      const k = t.dataset.kind;
      S.dlg = null;
      if (k === "delNote") {
        S.removedNote = true;
        S.note = 1;
        render();
        return toast("已从视频中移除 · 文章保留正文", openBtn("openArticle", "打开文章"));
      }
      if (k === "delArticle") {
        S.notes[0].article = false;
        S.scene = "add";
        render();
        return toast("文章已删除 · 视频笔记不受影响");
      }
      S.deleted = true;
      S.fail = "deleted";
      S.scene = "doc";
      render();
      return toast("视频已删除 · 文章里的引用标为「来源已删除」");
    }
  }
});

/* 悬停 300ms 或键盘聚焦时显示悬停卡（挂在胶囊内，绝对定位） */
function showCard(el) {
  hideCard();
  const r = refById(el.dataset.ref);
  el.insertAdjacentHTML("beforeend", hoverCard(r));
  const hc = el.querySelector(".hc");
  hc.style.left = "-6px";
  hc.style.bottom = "26px";
  icons();
}
function hideCard() {
  win.querySelectorAll(".doc .ts .hc").forEach(h => h.remove());
}
win.addEventListener("mouseover", e => {
  const el = e.target.closest(".doc .ts[data-ref]");
  if (!el || e.target.closest(".hc")) return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => showCard(el), 300);
});
win.addEventListener("mouseout", e => {
  const el = e.target.closest(".doc .ts[data-ref]");
  if (!el || el.contains(e.relatedTarget)) return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(hideCard, 150);
});
win.addEventListener("focusin", e => {
  const el = e.target.closest?.(".doc .ts[data-ref]");
  if (el) showCard(el);
});
win.addEventListener("focusout", e => {
  if (e.target.closest?.(".doc .ts[data-ref]") && !e.target.contains(e.relatedTarget)) hideCard();
});
window.addEventListener("keydown", e => {
  const el = document.activeElement?.closest?.(".doc .ts[data-ref]");
  if (el && e.key === "Enter") {
    e.preventDefault();
    return preview(el.dataset.ref, true);
  }
  if (document.activeElement?.matches?.(".reflist .r") && e.key === "Enter")
    return jump(document.activeElement.dataset.ref);
  if (e.key === "Escape") {
    if (S.dlg) return ((S.dlg = null), render());
    if (S.menu) {
      S.menu = false;
      S.titleIn = null;
      render();
      return win.querySelector("#menuBtn")?.focus();
    }
    if (S.ctx) return ((S.ctx = false), render());
    if (S.dock && win.querySelector("#dock.overlay")) return closeDock();
  }
  if (e.key === " " && S.dock && document.activeElement?.id === "dockPlay") {
    e.preventDefault();
    S.dock.playing = !S.dock.playing;
    render();
    win.querySelector("#dockPlay")?.focus();
  }
});
/* 标题统一：任一处改名，其他位置同步 */
win.addEventListener("input", e => {
  if (!e.target.matches("[data-title]")) return;
  const idx = onDoc() ? 0 : S.note;
  S.notes[idx].title = e.target.value;
});
win.addEventListener("change", e => e.target.matches("[data-title]") && render());
window.addEventListener("mock-width", e => {
  S.winW = e.detail;
  layout();
});

setScene(S.scene);

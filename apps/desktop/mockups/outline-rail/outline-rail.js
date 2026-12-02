/* 留白公式与 apps/desktop/src/utils/pageMargin.ts 一致 */
const SPECS = { narrow: [0.06, 80], medium: [0.16, 220], wide: [0.22, 280] };
const FLOOR = 32,
  MIN_TEXT = 540,
  OUTLINE_MIN = 176;
function pageMargin(w, preset) {
  const [ratio, cap] = SPECS[preset];
  const raw = Math.min(w * ratio, Math.max(FLOOR, (w - MIN_TEXT) / 2));
  return Math.round(Math.max(FLOOR, Math.min(cap, raw)));
}

const CHAPTERS = [
  ["为什么是本地优先", ["离线即常态", "数据归属"]],
  ["整体架构", ["存储层", "同步层", "冲突处理层"]],
  ["文档模型", ["块与文本", "版本向量"]],
  ["同步协议", ["握手", "增量拉取", "批量推送"]],
  ["冲突合并", ["同块并发编辑", "删除与编辑并发", "结构移动"]],
  ["附件与大文件", ["分片上传", "去重"]],
  ["多设备与权限", ["设备注册", "撤销设备"]],
  ["性能与监控", ["首屏加载", "同步延迟"]],
  ["迁移与升级", ["数据库迁移"]],
  ["回顾与后续", []],
];
const SHORT = [
  ["为什么是本地优先", []],
  ["整体架构", ["同步层"]],
  ["冲突合并", ["同块并发编辑"]],
  ["附件与大文件", []],
  ["回顾与后续", []],
];
const PARA = [
  "这一部分记录当时的取舍。我们优先保证在没有网络的情况下所有操作都能完成，联网之后再把变化合并回去，而不是让用户等待服务器确认。",
  "实现上把每次修改记成一条带设备标识和逻辑时钟的操作，本地先应用，再进入待推送队列。这样即便应用中途退出，下次启动也能从队列继续推送。",
  "实际跑下来，大部分冲突发生在同一段落被两台设备同时修改的时候。我们按字符级别合并文本，只有结构性冲突才需要提示用户确认。",
];

const $ = id => document.getElementById(id);

/* 对齐 useEdgeFade：只在还能往该方向滚时渐隐 */
function edgeFade(el) {
  const update = () => {
    el.style.setProperty("--ft", el.scrollTop > 1 ? "1" : "0");
    el.style.setProperty("--fb", el.scrollTop < el.scrollHeight - el.clientHeight - 1 ? "1" : "0");
  };
  if (!el._fade) {
    el.addEventListener("scroll", update, { passive: true });
    el._fade = true;
  }
  update();
}
const win = $("win"),
  scroll = $("scroll"),
  prose = $("prose"),
  side = $("side"),
  pop = $("pop");
let plan = "rail",
  headers = [],
  activeIdx = 0,
  collapsed = false;

function buildProse() {
  const long = $("count").value === "long";
  headers = [];
  let html = `<p>${PARA[0]}</p>`;
  (long ? CHAPTERS : SHORT).forEach(([h2, subs], ci) => {
    headers.push({ level: 2, title: h2 });
    html += `<h2 data-h="${headers.length - 1}">${h2}</h2><p>${PARA[ci % 3]}</p><p>${PARA[(ci + 1) % 3]}</p>`;
    subs.forEach((h3, si) => {
      headers.push({ level: 3, title: h3 });
      html += `<h3 data-h="${headers.length - 1}">${h3}</h3><p>${PARA[(ci + si + 2) % 3]}</p>`;
      if (!long) html += `<p>${PARA[si % 3]}</p><p>${PARA[(si + 1) % 3]}</p>`;
    });
  });
  prose.innerHTML = html;
}

const anchors = () => [...prose.querySelectorAll("[data-h]")];
function jump(i) {
  const a = anchors()[i];
  scroll.scrollTo({
    top: a.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 12,
    behavior: "smooth",
  });
}
function itemsHTML() {
  return headers
    .map(
      (h, i) =>
        `<div class="o-item ${h.level === 3 ? "l3" : ""}" data-i="${i}" style="--ind:${h.level === 3 ? 16 : 0}px">${h.title}</div>`
    )
    .join("");
}

function layout() {
  const w = scroll.clientWidth;
  const pm = pageMargin(w, $("preset").value);
  win.style.setProperty("--pm", pm + "px");
  collapsed = pm < OUTLINE_MIN;
  win.classList.toggle("collapsed", collapsed);
  win.className = win.className.replace(/plan-\w+/g, "").trim() + " plan-" + plan;
  $("marginInfo").textContent = `右留白 ${pm}px · ${collapsed ? "不足 176，收纳" : "常驻大纲列"}`;
  pop.classList.remove("open");
  $("floatBtn").classList.remove("on");
  $("heroOutlineBtn").classList.remove("on");
  renderSide();
  sync();
  edgeFade(scroll);
}

function renderSide() {
  side.innerHTML = "";
  if (!collapsed) {
    side.innerHTML = `<nav class="m-toc"><b>大纲</b>${itemsHTML()}</nav>`;
    return;
  }
  if (plan !== "rail") return;
  side.innerHTML = `<div class="rail-wrap"><div class="rail" id="rail">${headers
    .map(
      (h, i) =>
        `<div class="tick ${h.level === 3 ? "l3" : ""}" data-i="${i}" title=""><span></span></div>`
    )
    .join("")}</div>
    <div class="rail-panel" id="panel"><div class="panel-body fade-scroll">${itemsHTML()}</div></div></div>`;
  const rail = $("rail"),
    panel = $("panel");
  const avail = scroll.clientHeight - 48;
  const tickH = Math.max(6, Math.min(12, avail / headers.length));
  rail.style.setProperty("--tick-h", tickH + "px");
  rail.style.maxHeight = avail + "px";
  panel.style.right = "calc(50% + 16px)";
  panel.style.top = "0";
  let timer = 0;
  const open = () => {
    clearTimeout(timer);
    if (panel.classList.contains("open")) return;
    // 浮层底边离纸面底边留 12px（zoom 下 rect 已含缩放，换回 CSS 像素）
    const z = parseFloat(win.style.zoom) || 1;
    const room =
      ($("sheet").getBoundingClientRect().bottom - panel.getBoundingClientRect().top) / z - 12;
    panel.style.setProperty("--panel-max", Math.max(160, room) + "px");
    panel.classList.add("open");
    panel.querySelector(".o-item.on")?.scrollIntoView({ block: "nearest" });
    edgeFade(panel.querySelector(".panel-body"));
  };
  const close = () => {
    clearTimeout(timer);
    timer = setTimeout(() => panel.classList.remove("open"), 160);
  };
  [rail, panel].forEach(el => {
    el.addEventListener("mouseenter", open);
    el.addEventListener("mouseleave", close);
  });
}

function sync() {
  const list = anchors();
  const top = scroll.getBoundingClientRect().top;
  let idx = 0;
  if (scroll.scrollTop >= scroll.scrollHeight - scroll.clientHeight - 1) idx = list.length - 1;
  else
    list.forEach((a, i) => {
      if (a.getBoundingClientRect().top - top < 80) idx = i;
    });
  activeIdx = idx;
  document
    .querySelectorAll("[data-i]")
    .forEach(el => el.classList.toggle("on", +el.dataset.i === idx));
  const rail = $("rail");
  const tick = rail?.querySelector(".tick.on");
  if (rail && tick) {
    const r = rail.getBoundingClientRect(),
      t = tick.getBoundingClientRect();
    if (t.top < r.top + 8 || t.bottom > r.bottom - 8)
      rail.scrollTop += t.top - r.top - rail.clientHeight / 2;
  }
}

function togglePop(btn) {
  const opening = !pop.classList.contains("open");
  pop.classList.toggle("open", opening);
  btn.classList.toggle("on", opening);
  if (opening) {
    pop.innerHTML = `<b>大纲</b><div class="panel-body fade-scroll">${itemsHTML()}</div>`;
    const sheetR = $("sheet").getBoundingClientRect(),
      b = btn.getBoundingClientRect();
    pop.style.top = b.bottom - sheetR.top + 6 + "px";
    pop.style.right = sheetR.right - b.right + "px";
    // 弹层底部离纸面底边留 12px
    pop.style.setProperty(
      "--panel-max",
      (sheetR.bottom - b.bottom) / (parseFloat(win.style.zoom) || 1) - 6 - 12 + "px"
    );
    sync();
    edgeFade(pop.querySelector(".panel-body"));
  }
}

document.addEventListener("click", e => {
  const item = e.target.closest("[data-i]");
  if (item) {
    jump(+item.dataset.i);
    return;
  }
  const btn = e.target.closest("#floatBtn, #heroOutlineBtn");
  if (btn) {
    togglePop(btn);
    return;
  }
  if (!e.target.closest("#pop")) {
    pop.classList.remove("open");
    document.querySelectorAll("#floatBtn, #heroOutlineBtn").forEach(b => b.classList.remove("on"));
  }
});
let raf = 0;
scroll.addEventListener("scroll", () => {
  if (!raf)
    raf = requestAnimationFrame(() => {
      raf = 0;
      sync();
      edgeFade(scroll);
    });
  // 现状：页头按钮滚出视口后弹层跟着失去锚点
  if (plan === "now" && pop.classList.contains("open")) pop.classList.remove("open");
});

function fit() {
  const w = +$("winW").value;
  win.style.width = w + "px";
  if (innerWidth > 0) win.style.zoom = Math.min(1, (innerWidth - 24) / w, (innerHeight - 70) / 820);
  layout();
}
let lastW = 0;
new ResizeObserver(() => {
  if (scroll.clientWidth !== lastW) {
    lastW = scroll.clientWidth;
    layout();
  }
}).observe(scroll);
function setPlan(p) {
  plan = p;
  document
    .querySelectorAll("[data-plan]")
    .forEach(a => a.classList.toggle("on", a.dataset.plan === p));
  layout();
}
document.querySelectorAll("[data-plan]").forEach(a =>
  a.addEventListener("click", e => {
    e.preventDefault();
    history.replaceState(null, "", "#" + a.dataset.plan);
    setPlan(a.dataset.plan);
  })
);
["winW", "preset"].forEach(id => $(id).addEventListener("change", fit));
$("count").addEventListener("change", () => {
  buildProse();
  layout();
  scroll.scrollTop = 0;
});
$("theme").addEventListener(
  "change",
  e => (document.documentElement.dataset.theme = e.target.value)
);
addEventListener("resize", fit);

buildProse();
plan = (location.hash || "#rail").slice(1);
document
  .querySelectorAll("[data-plan]")
  .forEach(a => a.classList.toggle("on", a.dataset.plan === plan));
fit();
lucide.createIcons();

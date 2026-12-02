const ICON = {
  play: '<svg class="i" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M10 9l5 2.5-5 2.5z"/><path d="M8 21h8"/></svg>',
  x: '<svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  check: '<svg class="i" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  down: '<svg class="i" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  list: '<svg class="i" viewBox="0 0 24 24"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
  alert:
    '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>',
};

const COLLECTION = "从零开始的线性代数";
const ITEMS = [
  ["课程导言：为什么要学线性代数", "08:12"],
  ["向量是什么", "14:36"],
  ["线性组合、张成与基", "17:05"],
  ["矩阵与线性变换", "19:48"],
  ["矩阵乘法与复合变换", "15:22"],
  ["三维空间中的线性变换", "06:41"],
  ["行列式", "18:09"],
  ["逆矩阵、列空间与零空间", "21:30"],
  ["非方阵", "09:14"],
  ["点积与对偶性", "23:57"],
  ["叉积", "13:03"],
  ["以线性变换的眼光看叉积", "16:40"],
  ["克莱姆法则", "12:18"],
  ["基变换", "20:45"],
  ["特征向量与特征值", "26:11"],
  ["抽象向量空间", "24:33"],
  ["习题课（一）", "38:02"],
  ["习题课（二）", "41:27"],
].map(([title, duration], index) => ({ title, duration, index }));
const CURRENT = 6;

/** 无图封面：按序号派生有彩渐变，示意真实封面位置。 */
const cover = index => {
  const hue = (index * 47 + 18) % 360;
  return `background:linear-gradient(135deg,hsl(${hue} 42% 72%),hsl(${(hue + 40) % 360} 38% 58%))`;
};

const NOTES = {
  paste:
    "入口不变：从「添加 Bilibili 视频」打开，粘贴任意 B 站链接。合集页链接（space.bilibili.com/…/lists/…）现在也能粘贴。",
  single:
    "粘贴的是合集里的一集：照旧先显示这一个视频，下方多一行「属于合集」。只要一个视频的人直接添加，不多一步。",
  list: "勾选视图：默认只勾粘贴的那一集，「全选」一键改为全部。按住 Shift 点击连选一段。批量不选清晰度，每个视频按登录状态取默认档。",
  adding:
    "添加中：逐个解析并写入，已添加的立即出现在项目树里。弹窗锁定，只留「停止」，停止后已添加的保留。",
  failed: "部分失败：成功的不回滚，失败项留在列表里并写明原因，可只重试失败的。",
  nobatch:
    "白板、学习空间等暂不支持批量的入口：不显示「属于合集」那一行；粘贴合集页链接时提示改贴单个视频链接。",
};

let state = "paste";
let selected = new Set([CURRENT]);
let anchor = CURRENT;

const header = (title, sub) => `
  <div class="dlg-h"><div class="ic">${ICON.play}</div>
    <div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div>
    <button class="x" aria-label="关闭">${ICON.x}</button></div>`;

const preview = () => `
  <div class="pv"><div class="cv" style="${cover(CURRENT)}"></div>
    <div><div class="t">${COLLECTION} - ${ITEMS[CURRENT].title}</div><div class="m">Bilibili</div></div></div>`;

const qualityField = () => `
  <div class="field"><label>清晰度</label><div class="select">1080P 高清 ${ICON.down}</div></div>`;

const checkbox = mode => `<span class="cb ${mode}">${mode === "on" ? ICON.check : ""}</span>`;

function renderPaste(note) {
  return (
    header("添加 Bilibili 视频", "粘贴视频、分 P 或合集链接") +
    `
    <div class="dlg-b"><div class="field"><label>视频链接</label>
      <input class="input" value="${note ? "https://space.bilibili.com/2093725/lists/1845632?type=season" : "https://www.bilibili.com/video/BV1ys411472E?p=7"}"></div>
      ${note ? `<div class="errline">${ICON.alert}这是一个合集链接，这里一次只能添加一个视频，请粘贴单个视频的链接</div>` : ""}</div>
    <div class="dlg-f"><button class="btn sec">取消</button><button class="btn pri">解析</button></div>`
  );
}

function renderSingle(batch) {
  return (
    header("添加 Bilibili 视频") +
    `
    <div class="dlg-b">${preview()}${qualityField()}
      ${
        batch
          ? `<div class="rel">${ICON.list}<span class="tx">属于合集<b>「${COLLECTION}」</b> · 共 ${ITEMS.length} 个</span>
        <button class="btn" data-go="list">选择多个</button></div>`
          : ""
      }</div>
    <div class="dlg-f"><button class="btn sec">返回</button><button class="btn pri">添加</button></div>`
  );
}
function renderList() {
  const all = selected.size === ITEMS.length;
  const mode = all ? "on" : selected.size ? "mix" : "";
  const rows = ITEMS.map(
    item => `
    <div class="row ${selected.has(item.index) ? "on" : ""}" data-i="${item.index}">
      ${checkbox(selected.has(item.index) ? "on" : "")}
      <span class="no">${item.index + 1}</span>
      <span class="cv" style="${cover(item.index)}"></span>
      <span class="t">${item.title}</span>
      ${item.index === CURRENT ? '<span class="chip">当前</span>' : ""}
      <span class="d">${item.duration}</span></div>`
  ).join("");
  return (
    header(`合集「${COLLECTION}」`, `Bilibili · 共 ${ITEMS.length} 个`) +
    `
    <div class="dlg-b">
      <div class="lhead"><button class="lk" data-all style="display:flex;gap:8px;align-items:center;padding-left:6px">${checkbox(mode)}全选</button>
        <span class="sp"></span><span class="cnt">已选 ${selected.size} 个</span></div>
      <div class="list">${rows}</div></div>
    <div class="dlg-f"><span class="lead">按登录状态使用默认清晰度</span>
      <button class="btn sec" data-go="single">返回</button>
      <button class="btn pri" data-go="adding" ${selected.size ? "" : "disabled"}>添加 ${selected.size} 个</button></div>`
  );
}

/** 进度视图只列已勾选项；status 按示意写死。 */
function renderProgress(failed) {
  const picked = [...selected].sort((a, b) => a - b).map(i => ITEMS[i]);
  const status = n => {
    if (failed) return [1, 4].includes(n) ? "failed" : "done";
    return n < 3 ? "done" : n < 5 ? "resolving" : "pending";
  };
  const done = picked.filter((_, n) => status(n) === "done").length;
  const bad = picked.filter((_, n) => status(n) === "failed").length;
  const rows = picked
    .map((item, n) => {
      const s = status(n);
      const icon =
        s === "done"
          ? `<span class="ok">${ICON.check}</span>`
          : s === "failed"
            ? `<span class="bad">${ICON.alert}</span>`
            : s === "resolving"
              ? '<span class="spin"></span>'
              : '<span class="wait"></span>';
      return `<div class="row ${s}"><span class="st">${icon}</span>
      <span class="cv" style="${cover(item.index)}"></span>
      <span class="tw"><span class="t" style="display:block">${item.title}</span>
        ${s === "failed" ? '<span class="err">视频流不可用，可能需要大会员权限或视频已失效</span>' : ""}</span>
      <span class="d">${item.duration}</span></div>`;
    })
    .join("");
  const title = failed ? `已添加 ${done} 个，${bad} 个失败` : `正在添加 ${done} / ${picked.length}`;
  const foot = failed
    ? `<button class="btn sec">关闭</button><button class="btn pri">重试失败的 ${bad} 个</button>`
    : `<button class="btn sec">停止</button>`;
  return (
    header(title, `合集「${COLLECTION}」`) +
    `
    <div class="dlg-b">${failed ? "" : `<div class="bar"><i style="width:${(done / picked.length) * 100}%"></i></div>`}
      <div class="list">${rows}</div></div>
    <div class="dlg-f">${foot}</div>`
  );
}

function render() {
  if ((state === "adding" || state === "failed") && selected.size < 6)
    selected = new Set([4, 5, 6, 7, 8, 9]);
  const dlg = document.getElementById("dlg");
  dlg.innerHTML = {
    paste: () => renderPaste(false),
    single: () => renderSingle(true),
    list: renderList,
    adding: () => renderProgress(false),
    failed: () => renderProgress(true),
    nobatch: () => renderPaste(true),
  }[state]();
  document.getElementById("note").textContent = NOTES[state];
  document
    .querySelectorAll(".ctrl [data-s]")
    .forEach(b => b.setAttribute("aria-pressed", b.dataset.s === state));
}

document.addEventListener("click", event => {
  const go = event.target.closest("[data-s],[data-go]");
  if (go) {
    state = go.dataset.s || go.dataset.go;
    render();
    return;
  }
  if (event.target.closest("[data-all]")) {
    selected = selected.size === ITEMS.length ? new Set() : new Set(ITEMS.map(i => i.index));
    render();
    return;
  }
  const row = event.target.closest(".row[data-i]");
  if (row) {
    const i = Number(row.dataset.i);
    if (event.shiftKey) {
      const [from, to] = [Math.min(anchor, i), Math.max(anchor, i)];
      for (let k = from; k <= to; k++) selected.add(k);
    } else if (selected.has(i)) selected.delete(i);
    else selected.add(i);
    anchor = i;
    render();
  }
});
document.getElementById("theme").addEventListener("click", () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "paper" ? "cocoa" : "paper";
});
render();

// 列表页：状态 + 派生筛选 + 渲染。事件统一走 data-act，在 actions.js 分发。
const S = {
  route: "library",
  readerId: null,
  tag: null,
  status: "all",
  query: "",
  view: "cover",
  source: "all",
  sort: "opened",
  includeArchived: false,
  sel: new Set(),
  anchor: null,
  expanded: new Set(["课程", "课程/机器学习", "论文"]),
};
const $app = document.getElementById("app");

const isUnsorted = p => p.tags.length === 0 && p.status !== "archived";
const matchSource = p =>
  S.source === "all" || (S.source === "missing" ? p.missing : p.source === S.source);
const matchQuery = p => {
  const q = S.query.trim().toLowerCase();
  if (!q) return true;
  return [p.title, p.file, p.author, p.venue, p.note, ...p.tags].some(v =>
    String(v || "")
      .toLowerCase()
      .includes(q)
  );
};
// 标签 + 来源 + 搜索，不含状态；chips 计数基于它
const scoped = () =>
  PDFS.filter(p => (!S.tag || hasTagUnder(p, S.tag)) && matchSource(p) && matchQuery(p));
const statusMatch = (p, st) => {
  if (st === "all") return p.status !== "archived" || (S.tag && S.includeArchived);
  if (st === "unsorted") return isUnsorted(p);
  return p.status === st;
};
function sorted(list) {
  const by = {
    opened: (a, b) => (a.opened ?? 1e9) - (b.opened ?? 1e9),
    added: (a, b) => b.added - a.added,
    title: (a, b) => a.title.localeCompare(b.title, "zh"),
    progress: (a, b) => pct(b) - pct(a),
  }[S.sort];
  return [...list].sort(by);
}
const visible = () => sorted(scoped().filter(p => statusMatch(p, S.status)));

function renderSidebar() {
  const nav = (ic, label, on, act = "", extra = "") =>
    `<button class="nav ${on ? "on" : ""}" data-act="${act}">${icon(ic)}<span>${label}</span>${extra}</button>`;
  const pdfOn = S.route === "library" && !S.tag;
  return `<aside class="side">
    <div class="side-top"><span class="logo">τ</span>Tau</div>
    ${nav("home", "首页")}${nav("note", "笔记")}
    <div class="group-label">学习</div>
    ${nav("book", "Notebook")}
    ${nav("pdf", "PDF", pdfOn, "nav-pdf", `<em>${PDFS.length}</em>`)}
    ${
      S.route === "library"
        ? `<div class="tree">${childrenOf(null)
            .map(t => treeNode(t, 0))
            .join("")}
      <div class="tn tn-add" data-act="tag-new" style="padding-left:10px"><span class="hash">${icon("plus", 13)}</span><span class="nm">新建标签</span></div></div>`
        : ""
    }
    ${nav("walk", "漫步")}${nav("cards", "闪卡")}
  </aside>`;
}

function treeNode(path, depth) {
  const kids = childrenOf(path);
  const open = S.expanded.has(path);
  const count = PDFS.filter(p => hasTagUnder(p, path)).length;
  const lead = kids.length
    ? `<span class="car ${open ? "open" : ""}" data-act="tag-fold" data-tag="${esc(path)}">${icon("right", 12)}</span>`
    : `<span class="hash">#</span>`;
  const row = `<div class="tn ${S.tag === path ? "on" : ""}" data-act="tag-pick" data-tag="${esc(path)}" style="padding-left:${10 + depth * 14}px">
    ${lead}<span class="nm">${esc(leafName(path))}</span><em>${count}</em>
    <span class="more" data-act="tag-menu" data-tag="${esc(path)}">${icon("more", 14)}</span></div>`;
  return row + (open ? kids.map(k => treeNode(k, depth + 1)).join("") : "");
}

function renderHeader() {
  const reading = PDFS.filter(p => p.status === "reading").length;
  const unsorted = PDFS.filter(isUnsorted).length;
  const crumb = S.tag
    ? S.tag
        .split("/")
        .map((s, i, a) => (i === a.length - 1 ? esc(s) : `<span class="crumb">${esc(s)} /</span>`))
        .join(" ")
    : "PDF";
  return `<div class="ph">
    <h1>${S.tag ? `<span class="crumb" data-act="tag-clear" style="cursor:pointer">PDF /</span> ${crumb}` : crumb}</h1>
    <span class="meta"><b>${PDFS.length}</b> 份 · <b>${reading}</b> 在读 · <b>${unsorted}</b> 未整理</span>
    <label class="search">${icon("search", 14)}<input class="inp" id="q" placeholder="搜索标题、作者、出处、标签…" value="${esc(S.query)}" /></label>
    <button class="btn primary" data-act="add">${icon("plus", 15)}添加</button>
  </div>`;
}

function renderChips() {
  const base = scoped();
  const keys = [
    ["all", "全部"],
    ["unsorted", "未整理"],
    ["reading", "在读"],
    ["unread", "待读"],
    ["done", "已读"],
    ["archived", "归档"],
  ];
  const chips = keys
    .map(([k, l]) => {
      const n = base.filter(p =>
        k === "all" ? p.status !== "archived" : statusMatch(p, k)
      ).length;
      return `<button class="chip ${S.status === k ? "on" : ""}" data-act="status" data-k="${k}">${l}<em>${n}</em></button>`;
    })
    .join("");
  const drop = (act, label, val) =>
    `<button class="drop" data-act="${act}">${label}<b>${val}</b>${icon("down", 13)}</button>`;
  return `<div class="chips">${chips}</div>
  <div class="tools">
    ${drop("source", "", SOURCES[S.source])}${drop("sort", "排序：", SORTS[S.sort])}
    ${S.tag && S.status === "all" ? `<button class="drop" data-act="incl-arch">${ckBox(S.includeArchived)}<span style="margin-left:4px">包含已归档</span></button>` : ""}
    <span class="sp"></span>
    <div class="views">
      <button class="icon-btn ${S.view === "cover" ? "on" : ""}" data-act="view" data-k="cover" title="封面墙">${icon("grid", 15)}</button>
      <button class="icon-btn ${S.view === "list" ? "on" : ""}" data-act="view" data-k="list" title="列表">${icon("list", 15)}</button>
    </div>
  </div>
  ${renderBatch()}`;
}

function renderBatch() {
  const n = S.sel.size;
  const allArch = n && [...S.sel].every(id => byId(id).status === "archived");
  return `<div class="batch ${n ? "on" : ""}"><div><div class="batch-in">
    <span class="cnt">已选 ${n} 份</span>
    <button class="btn sm" data-act="b-tag">${icon("tag", 14)}打标签</button>
    <button class="btn sm" data-act="b-status">${icon("circle", 14)}设状态${icon("down", 12)}</button>
    <button class="btn sm" data-act="b-archive">${icon("archive", 14)}${allArch ? "取消归档" : "归档"}</button>
    <button class="btn sm" data-act="b-index">${icon("spark", 14)}建索引</button>
    <button class="btn sm" data-act="b-bib">${icon("copy", 14)}复制 BibTeX</button>
    <span class="div"></span>
    <button class="btn sm danger" data-act="b-del">${icon("trash", 14)}删除</button>
    <span class="sp"></span>
    <button class="btn sm" data-act="b-cancel">取消 <kbd>Esc</kbd></button>
  </div></div></div>`;
}

const cover = (p, cls = "") =>
  `<div class="cv ${cls}" style="--h:${hueOf(p.id)}"><div class="big">${esc(titleOf(p))}</div><div class="ln"></div><div class="ln s"></div></div>`;

function infoLine(p) {
  if (p.missing) return `<div class="inf warn">${icon("alert", 12)}文件缺失 · 重新定位</div>`;
  if (p.status === "reading")
    return `<div class="inf">读到 ${pct(p)}%${p.ann ? ` · ${p.ann} 条批注` : ""}</div>`;
  return `<div class="inf">${p.pages} 页${p.ann ? ` · ${p.ann} 条批注` : ""}</div>`;
}

function renderRecent() {
  const showRecent =
    S.view === "cover" && S.status === "all" && !S.tag && !S.query && S.source === "all";
  if (!showRecent) return "";
  const list = PDFS.filter(p => p.opened != null && p.status !== "archived")
    .sort((a, b) => a.opened - b.opened)
    .slice(0, 3);
  return `<div class="sec-h">最近打开</div><div class="recent">${list
    .map(
      p => `
    <button class="rc" data-act="open" data-id="${p.id}">${cover(p)}
      <div style="min-width:0;flex:1"><div class="tt">${esc(titleOf(p))}</div>
      <div class="sub">${agoText(p.opened)} · 第 ${p.page || 1} / ${p.pages} 页</div>
      <div class="bar"><i style="width:${pct(p)}%"></i></div></div></button>`
    )
    .join("")}</div>`;
}

function renderCovers(list) {
  return `<div class="grid">${list
    .map(
      p => `
    <div class="card ${S.sel.has(p.id) ? "sel" : ""} ${p.missing ? "missing" : ""}" data-act="item" data-id="${p.id}">
      ${cover(p)}
      <span data-act="check" data-id="${p.id}">${ckBox(S.sel.has(p.id))}</span>
      <button class="cmore" data-act="item-menu" data-id="${p.id}">${icon("more", 14)}</button>
      <div class="ttl">${esc(titleOf(p))}</div>${infoLine(p)}
    </div>`
    )
    .join("")}</div>`;
}

function statusCell(p) {
  const label = STATUS[p.status].label;
  if (p.status === "reading")
    return `<span class="st"><span class="sd reading"></span>${pct(p)}%<span class="bar"><i style="width:${pct(p)}%"></i></span></span>`;
  return `<span class="st"><span class="sd ${p.status}"></span>${label}</span>`;
}

function renderList(list) {
  const idxTitle = { ok: "索引就绪", ing: "索引中", no: "未建索引" };
  const rows = list
    .map(p => {
      const sub = [p.author, p.year, p.venue].filter(Boolean).join(" · ") || esc(p.file);
      const tags =
        p.tags
          .slice(0, 2)
          .map(t => `<span class="pill ${toneOf(t)}" title="${esc(t)}">${esc(leafName(t))}</span>`)
          .join("") +
        (p.tags.length > 2 ? `<span class="pill t5">+${p.tags.length - 2}</span>` : "") +
        (p.tags.length ? "" : `<span class="add">+ 标签</span>`);
      return `<tr class="row ${S.sel.has(p.id) ? "sel" : ""}" data-act="item" data-id="${p.id}">
      <td style="width:28px"><span data-act="check" data-id="${p.id}">${ckBox(S.sel.has(p.id))}</span></td>
      <td><div class="tcell">${cover(p)}<div style="min-width:0"><div class="t1">${esc(titleOf(p))}</div>
        <div class="t2">${p.missing ? `<span class="danger">文件缺失 · 重新定位</span>` : esc(sub)}</div></div></div></td>
      <td><div class="tags" data-act="row-tags" data-id="${p.id}">${tags}</div></td>
      <td>${statusCell(p)}</td>
      <td class="num">${p.ann || "—"}</td>
      <td><span class="idx ${p.index}" title="${idxTitle[p.index]}"></span></td>
      <td class="num">${agoText(p.opened)}</td>
      <td style="width:36px"><button class="icon-btn" data-act="item-menu" data-id="${p.id}">${icon("more", 15)}</button></td></tr>`;
    })
    .join("");
  return `<table class="tbl"><thead><tr><th></th><th>标题</th><th>标签</th><th>状态</th><th>批注</th><th>索引</th><th>最近打开</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBody() {
  const list = visible();
  let hint = "";
  if (S.tag && S.status === "all" && !S.includeArchived) {
    const arch = scoped().filter(p => p.status === "archived").length;
    if (arch && !list.length)
      hint = `<div class="hint">${icon("info", 16)}<span>「${esc(leafName(S.tag))}」下的 ${arch} 份都已归档，默认不在「全部」里显示。</span><span class="sp"></span><button class="btn sm outline" data-act="incl-arch">包含已归档</button></div>`;
  }
  if (!list.length) {
    const empty =
      S.status === "unsorted"
        ? ["都整理好了", "没有未打标签的 PDF。"]
        : S.query
          ? ["没有匹配的 PDF", "换个关键词，或清空筛选。"]
          : ["这里还没有 PDF", "拖入文件或文件夹，或点右上角「添加」。"];
    return hint + (hint ? "" : `<div class="empty"><b>${empty[0]}</b>${empty[1]}</div>`);
  }
  const head = renderRecent()
    ? `${renderRecent()}<div class="sec-h">全部文件<em>${list.length}</em></div>`
    : "";
  return hint + head + (S.view === "cover" ? renderCovers(list) : renderList(list));
}

function renderLibrary() {
  $app.innerHTML = `${renderSidebar()}<div class="main"><div class="paper ${S.sel.size ? "selecting" : ""}">
    ${renderHeader()}${renderChips()}<div class="scroll" id="scroll">${renderBody()}</div></div></div>`;
}

function render() {
  if (S.route === "reader") renderReader();
  else renderLibrary();
}

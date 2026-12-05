// 阅读页：面包屑右侧「信息 / 状态」轻入口；底栏翻页演示半自动状态
function openReader(id) {
  const p = byId(id);
  // 首次打开 → 在读；已读/归档重新打开不倒退
  const prev = { status: p.status, opened: p.opened, page: p.page };
  if (p.status === "unread") p.status = "reading";
  if (!p.page) p.page = 1;
  p.opened = 0;
  S.route = "reader";
  S.readerId = id;
  S.sel.clear();
  render();
  if (prev.status === "unread")
    toast("已标为在读", {
      label: "撤销",
      run: () => {
        Object.assign(p, prev);
        render();
      },
    });
}

function renderReader() {
  const p = byId(S.readerId);
  const lines = Array.from(
    { length: 26 },
    (_, i) =>
      `<div class="l ${i === 7 || i === 8 ? "hl" : ""}" style="width:${[96, 88, 100, 92, 72][i % 5]}%"></div>`
  ).join("");
  $app.innerHTML = `${renderSidebar()}<div class="main"><div class="paper reader">
    <div class="rd-top">
      <button class="icon-btn" data-act="back" title="返回 PDF">${icon("left", 16)}</button>
      <div class="rd-crumb"><span>PDF</span><span>/</span><b>${esc(titleOf(p))}</b></div>
      <button class="rd-entry" data-act="rd-info"><span class="sd ${p.status}"></span>${STATUS[p.status].label}${icon("down", 12)}</button>
      <span class="sp"></span>
      <button class="icon-btn" title="高亮">${icon("hl", 16)}</button>
      <button class="icon-btn" title="信息" data-act="rd-edit">${icon("info", 16)}</button>
    </div>
    <div class="rd-stage"><div class="rd-page"><h2>${esc(titleOf(p))}</h2><div class="au">${esc(p.author || p.file)}${p.year ? " · " + p.year : ""}</div>${lines}</div></div>
    <div class="rd-bar">
      <button class="icon-btn" data-act="rd-prev" ${p.page <= 1 ? "disabled" : ""}>${icon("left", 15)}</button>
      <span class="pg">第 ${p.page} / ${p.pages} 页</span>
      <button class="icon-btn" data-act="rd-next" ${p.page >= p.pages ? "disabled" : ""}>${icon("right", 15)}</button>
      <div class="bar"><i style="width:${pct(p)}%"></i></div>
      <span class="sp"></span>
      <button class="btn sm outline" data-act="rd-last" ${p.page >= p.pages ? "disabled" : ""}>${icon("skip", 13)}跳到末页</button>
    </div>
  </div></div>`;
}

function gotoPage(n) {
  const p = byId(S.readerId);
  const prev = { status: p.status, page: p.page };
  p.page = Math.max(1, Math.min(p.pages, n));
  // 到末页且页数 > 1 才自动已读；已读/归档不动
  const autoDone = p.page === p.pages && p.pages > 1 && p.status === "reading";
  if (autoDone) p.status = "done";
  render();
  if (autoDone)
    toast("读到最后一页，已标为已读", {
      label: "撤销",
      run: () => {
        p.status = prev.status;
        render();
      },
    });
}

function openReaderPop(anchor) {
  const p = byId(S.readerId);
  const items = [
    { k: "done", label: "标为已读", icon: "check", on: p.status === "done" },
    { k: "reading", label: "标为在读", icon: "book", on: p.status === "reading" },
    { k: "unread", label: "标为待读", icon: "circle", on: p.status === "unread" },
    "-",
    { k: "archived", label: p.status === "archived" ? "取消归档" : "归档", icon: "archive" },
    { k: "tags", label: p.tags.length ? "编辑标签" : "补标签", icon: "tag" },
    { k: "info", label: "PDF 信息…", icon: "info" },
  ];
  const tags = p.tags.length
    ? `<div class="tags">${p.tags.map(t => `<span class="pill ${toneOf(t)}">${esc(t)}</span>`).join("")}</div>`
    : `<div class="sline">还没有标签</div>`;
  openPop(anchor, `<div class="rd-pop">${tags}<div class="sep"></div>${menu(items)}</div>`, {
    width: 230,
    onClick: (e, k) => {
      if (!k) return;
      closePop();
      if (k === "info") return openInfo(p.id);
      if (k === "tags") return openTagPicker(anchor, [p.id]);
      setStatus([p.id], k === "archived" && p.status === "archived" ? "unarchive" : k);
    },
  });
}

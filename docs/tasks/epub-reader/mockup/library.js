// Sidebar + EPUB Library View (Cover Wall, List View, Unified Batch Selection, Dialogs)
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function tagTone(tag) {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) % 5;
  return "t" + (h + 1);
}

function bookTagTree() {
  const counts = {};
  for (const b of D.books) {
    if (b.status === "archived") continue;
    const seen = new Set();
    for (const t of b.tags) {
      const parts = t.split("/");
      let acc = "";
      for (const p of parts) {
        acc = acc ? acc + "/" + p : p;
        if (!seen.has(acc)) {
          seen.add(acc);
          counts[acc] = (counts[acc] || 0) + 1;
        }
      }
    }
  }
  const order = [
    "技术",
    "技术/产品设计",
    "技术/系统设计",
    "论文",
    "论文/深度学习",
    "论文/分布式",
    "社科",
    "社科/认知与方法",
    "社科/经济",
    "文学",
    "文学/小说",
    "精读",
  ];
  return order
    .filter(k => counts[k])
    .map(k => ({ path: k, label: k.split("/").pop(), sub: k.includes("/"), count: counts[k] }));
}

function scopedBooks() {
  const q = S.libQuery.trim().toLowerCase();
  return D.books.filter(b => {
    if (S.libFormat !== "all" && b.format !== S.libFormat) return false;
    if (S.libTag && !b.tags.some(t => t === S.libTag || t.startsWith(S.libTag + "/"))) return false;
    if (q) {
      const hay = [
        b.title,
        b.author,
        b.publisher,
        b.venue,
        b.isbn,
        b.doi,
        b.fileName,
        b.summary,
        b.format,
        ...b.tags,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function filteredBooks() {
  return scopedBooks().filter(b => {
    if (S.libStatus === "all") return b.status !== "archived";
    if (S.libStatus === "unsorted") return b.tags.length === 0 && b.status !== "archived";
    return b.status === S.libStatus;
  });
}

function renderSidebar(collapsed) {
  const tags = bookTagTree();
  return `<aside class="sb ${collapsed ? "collapsed" : ""}">
    <div class="sb-brand"><span class="dot">T</span><span>Tau</span></div>
    <div class="sb-grp">日常</div>
    <button class="sb-item" type="button">${icon("flame", 15)}<span>今日</span></button>
    <div class="sb-grp">知识</div>
    <button class="sb-item" type="button">${icon("layers", 15)}<span>卡片</span></button>
    <button class="sb-item" type="button">${icon("file", 15)}<span>文章</span></button>
    <div class="sb-grp">学习</div>
    <button class="sb-item" type="button">${icon("flask", 15)}<span>Notebook</span></button>
    <button class="sb-item on" type="button" data-act="go-lib">${icon("book", 15)}<span>电子书</span><span class="cnt">${D.books.filter(b => b.status !== "archived").length}</span></button>
    <div class="sb-tags">
      ${tags.map(t => `<button class="sb-tag ${t.sub ? "sub" : ""} ${S.libTag === t.path ? "on" : ""}" type="button" data-act="lib-tag" data-tag="${esc(t.path)}">${icon("tag", 12)}<span>${esc(t.label)}</span><span class="cnt">${t.count}</span></button>`).join("")}
    </div>
    <button class="sb-item" type="button">${icon("video", 15)}<span>音视频</span></button>
  </aside>`;
}

function renderCoverArt(b) {
  if (b.format === "pdf") {
    return `<div class="pdf-cover-paper">
      <div>
        <div style="font-size:10px;color:var(--ink3);margin-bottom:4px">${esc(b.venue || b.series)} · ${b.year}</div>
        <div style="font-size:13.5px;font-weight:700;line-height:1.3;color:var(--ink1)">${esc(b.title)}</div>
        <div class="pdf-lines"><i style="width:94%"></i><i class="hl" style="width:82%"></i><i style="width:96%"></i><i style="width:74%"></i><i style="width:88%"></i></div>
      </div>
      <div style="font-size:10.5px;color:var(--ink2);display:flex;justify-content:space-between;align-items:center">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.author)}</span>
        <span class="tabnum" style="color:var(--ink3);flex:none">${b.pages}p</span>
      </div>
      ${b.progress > 0 ? `<span class="bc-prog" style="background:var(--line1)"><i style="width:${Math.round(b.progress * 100)}%;background:var(--accent)"></i></span>` : ""}
    </div>`;
  }
  return `<div class="book-cover" style="background:${b.cover}">
    <span class="bc-series">${esc(b.series)}</span>
    <span class="bc-title">${esc(b.title)}</span>
    <span class="bc-author">${esc(b.author)}</span>
    ${b.progress > 0 ? `<span class="bc-prog"><i style="width:${Math.round(b.progress * 100)}%"></i></span>` : ""}
  </div>`;
}

function progressText(b) {
  if (b.format === "pdf")
    return b.page > 0 ? `第 ${b.page}/${b.pages} 页` : STATUS_META[b.status].label;
  return b.progress > 0 ? Math.round(b.progress * 100) + "%" : STATUS_META[b.status].label;
}

function renderLibrary() {
  const scoped = scopedBooks();
  const books = filteredBooks();
  const activeScoped = scoped.filter(b => b.status !== "archived");
  const counts = {
    all: activeScoped.length,
    unsorted: activeScoped.filter(b => b.tags.length === 0).length,
    reading: scoped.filter(b => b.status === "reading").length,
    unread: scoped.filter(b => b.status === "unread").length,
    done: scoped.filter(b => b.status === "done").length,
    archived: scoped.filter(b => b.status === "archived").length,
  };
  const recent = D.books.filter(b => b.status === "reading" && b.progress > 0).slice(0, 3);
  const showRecent =
    !S.selecting &&
    S.libLayout === "cover" &&
    !S.libTag &&
    S.libFormat === "all" &&
    S.libStatus === "all" &&
    !S.libQuery.trim() &&
    recent.length > 0;
  const selBooks = D.books.filter(b => S.selectedIds.has(b.id));
  const selSize = selBooks.length;
  const hasSelPdf = selBooks.some(b => b.format === "pdf");
  const allSelected = books.length > 0 && books.every(b => S.selectedIds.has(b.id));

  const formatSeg = `<div class="seg" title="按格式筛选（后续新增 MOBI / AZW3 / CBZ 等格式也将聚合于此）">
    ${[
      ["all", "全部"],
      ["pdf", "PDF"],
      ["epub", "EPUB"],
    ]
      .map(
        ([k, l]) =>
          `<button class="${S.libFormat === k ? "on" : ""}" type="button" data-act="lib-format" data-format="${k}">${l}</button>`
      )
      .join("")}
  </div>`;

  const statusChips = [
    ["all", "全部"],
    ["unsorted", "未整理"],
    ["reading", "在读"],
    ["unread", "待读"],
    ["done", "已读"],
    ["archived", "归档"],
  ]
    .map(
      ([k, label]) =>
        `<button class="chip ${S.libStatus === k ? "on" : ""}" type="button" data-act="lib-status" data-status="${k}">${label}<span class="n tabnum">${counts[k]}</span></button>`
    )
    .join("");

  const batchBar = S.selecting
    ? `<div class="batch-bar">
    <span class="batch-cnt"><span class="batch-dot"></span>已选 <span class="tabnum">${selSize}</span> 本</span>
    <button class="btn sm outline" type="button" data-act="batch-all">${allSelected ? "取消全选" : "全选当前"}</button>
    <span class="sep-v"></span>
    <button class="btn sm" type="button" data-act="batch-tag" ${selSize ? "" : "disabled"}>${icon("tag", 13)}打标签</button>
    <button class="btn sm" type="button" data-act="batch-status" data-status="done" ${selSize ? "" : "disabled"}>${icon("check", 13)}标为已读</button>
    <button class="btn sm" type="button" data-act="batch-status" data-status="archived" ${selSize ? "" : "disabled"}>${icon("archive", 13)}归档</button>
    <button class="btn sm" type="button" data-act="batch-index" ${selSize ? "" : "disabled"}>${icon("sparkles", 13)}建 AI 索引</button>
    ${hasSelPdf ? `<button class="btn sm" type="button" data-act="batch-bibtex">${icon("copy", 13)}复制 BibTeX</button>` : ""}
    <span class="sp"></span>
    <button class="btn sm danger" type="button" data-act="batch-delete" ${selSize ? "" : "disabled"}>${icon("trash", 13)}删除 (${selSize}) ⌫</button>
    <button class="btn sm" type="button" data-act="toggle-select">退出</button>
  </div>`
    : "";

  const recentHtml = showRecent
    ? `<div class="sec-label">最近阅读（PDF 与 EPUB 按最近打开混排）</div>
    <div class="recent-row">
      ${recent
        .map(
          b => `<button class="recent-card" type="button" data-act="open-book" data-id="${b.id}">
        <div class="mini-cover" style="background:${b.format === "pdf" ? "var(--surface);color:var(--ink1);border:1px solid var(--line1)" : b.cover}"><span>${esc(b.title.slice(0, 4))}</span><span style="opacity:.75;font-weight:600">${b.format.toUpperCase()}</span></div>
        <div class="rc-info">
          <div class="rc-title">${esc(b.title)}</div>
          <div class="rc-ch">${esc(b.lastChapter)}</div>
          <div class="rc-meta"><div class="prog-bar"><i style="width:${Math.round(b.progress * 100)}%"></i></div><span class="tabnum">${progressText(b)}</span><span>${b.lastOpen}</span></div>
        </div>
      </button>`
        )
        .join("")}
    </div>`
    : "";

  const itemsHtml =
    S.libLayout === "cover"
      ? `<div class="cover-grid">${books
          .map(b => {
            const isSel = S.selectedIds.has(b.id);
            return `<div class="book-card ${isSel ? "selected" : ""}" data-act="book-click" data-id="${b.id}">
          <div class="book-cover-wrap">
            ${renderCoverArt(b)}
            <div class="bc-top-right">
              ${
                S.selecting
                  ? `<button class="sel-chk ${b.format === "pdf" ? "list-chk" : ""} ${isSel ? "on" : ""}" type="button" data-act="book-toggle" data-id="${b.id}">${icon("check", 12)}</button>`
                  : `<button class="bc-more" type="button" title="书籍信息与操作" data-act="book-info" data-id="${b.id}">${icon("more", 14)}</button>`
              }
            </div>
          </div>
          <div class="book-meta-title">${esc(b.title)}</div>
          <div class="book-meta-sub"><span class="fmt-tag ${b.format}">${b.format.toUpperCase()}</span><span class="book-meta-author">${esc(b.author)}</span><span class="book-meta-prog">·</span><span class="tabnum book-meta-prog">${progressText(b)}</span></div>
        </div>`;
          })
          .join("")}</div>`
      : `<div class="list-table ${S.selecting ? "selecting" : ""}">
        <div class="list-head">
          ${S.selecting ? `<button class="sel-chk list-chk ${allSelected ? "on" : ""}" type="button" data-act="batch-all">${icon("check", 12)}</button>` : ""}
          <span>书名 / 作者 / 格式</span><span>标签</span><span>状态与进度</span><span>标注</span><span>最近阅读</span><span></span>
        </div>
        ${books
          .map(b => {
            const isSel = S.selectedIds.has(b.id);
            return `<div class="list-row ${isSel ? "selected" : ""}" data-act="book-click" data-id="${b.id}">
            ${S.selecting ? `<button class="sel-chk list-chk ${isSel ? "on" : ""}" type="button" data-act="book-toggle" data-id="${b.id}">${icon("check", 12)}</button>` : ""}
            <div class="lr-main">
              <div class="lr-thumb" style="background:${b.format === "pdf" ? "var(--well);border:1px solid var(--line1)" : b.cover}"></div>
              <div style="min-width:0">
                <div style="display:flex;align-items:center;gap:6px"><span class="fmt-tag ${b.format}">${b.format.toUpperCase()}</span><span class="lr-t">${esc(b.title)}</span></div>
                <div class="lr-sub">${esc(b.author)} · ${esc(b.format === "pdf" ? b.venue : b.publisher)} · ${b.year}</div>
              </div>
            </div>
            <div style="display:flex;gap:4px;overflow:hidden">${
              b.tags
                .slice(0, 2)
                .map(t => `<span class="pill ${tagTone(t)}">${esc(t.split("/").pop())}</span>`)
                .join("") || `<span style="color:var(--ink3);font-size:11.5px">未整理</span>`
            }</div>
            <div style="display:flex;align-items:center;gap:6px;font-size:12px"><span class="sd ${b.status}"></span><span class="tabnum">${progressText(b)}</span></div>
            <div class="tabnum" style="font-size:12px;color:var(--ink2)">${b.annCount || "—"}</div>
            <div style="font-size:11.5px;color:var(--ink3)">${b.lastOpen}</div>
            <button class="icon-btn sm" type="button" title="书籍信息" data-act="book-info" data-id="${b.id}">${icon("info", 14)}</button>
          </div>`;
          })
          .join("")}
      </div>`;

  return `${renderSidebar(false)}
  <div class="main-col">
    <section class="paper">
      <div class="lib-head">
        <div class="lib-title">
          <h2>${S.libTag ? esc(S.libTag) : "电子书"}</h2>
          <span class="stat tabnum">${D.books.filter(b => b.status !== "archived").length} 本（${D.books.filter(b => b.format === "pdf" && b.status !== "archived").length} PDF · ${D.books.filter(b => b.format === "epub" && b.status !== "archived").length} EPUB）· ${counts.reading} 在读</span>
        </div>
        <div class="lib-actions">
          <label class="search-box">${icon("search", 14)}<input id="lib-q" type="text" placeholder="搜书名、作者、DOI/ISBN、标签…" value="${esc(S.libQuery)}" /></label>
          <button class="btn outline ${S.selecting ? "on" : ""}" type="button" data-act="toggle-select">${icon("checks", 14)}批量选择</button>
          <button class="btn primary" type="button" data-act="open-import">${icon("plus", 14)}添加电子书</button>
        </div>
      </div>
      <div class="lib-bar">
        ${formatSeg}
        <span class="sep-v"></span>
        ${statusChips}
        <span class="sp"></span>
        <div class="seg">
          <button class="${S.libLayout === "cover" ? "on" : ""}" type="button" data-act="lib-layout" data-layout="cover">${icon("grid", 13)}封面</button>
          <button class="${S.libLayout === "list" ? "on" : ""}" type="button" data-act="lib-layout" data-layout="list">${icon("list", 13)}列表</button>
        </div>
      </div>
      ${batchBar}
      <div class="lib-scroll">
        ${recentHtml}
        <div class="sec-label">${S.libTag ? "该标签下电子书" : S.libFormat === "all" ? "全部电子书" : S.libFormat.toUpperCase() + " 电子书"}（${books.length}）</div>
        ${books.length ? itemsHtml : `<div style="padding:48px 0;text-align:center;color:var(--ink3)">当前筛选下没有电子书</div>`}
      </div>
    </section>
  </div>`;
}

function renderBookInfoDialog(book) {
  const isPdf = book.format === "pdf";
  return `<div class="dlg-mask" data-act="close-dlg">
    <div class="dlg" onclick="event.stopPropagation()">
      <div class="dlg-head">
        <h2>${isPdf ? "PDF 信息（PdfInfoDialog · 含 DOI / BibTeX）" : "电子书信息（EbookInfoDialog · OPF 自动提取）"}</h2>
        <button class="icon-btn sm" type="button" data-act="close-dlg">${icon("x", 15)}</button>
      </div>
      <div class="form-grid">
        <div class="field full"><label>标题</label><input id="ed-title" value="${esc(book.title)}" /></div>
        <div class="field"><label>作者</label><input id="ed-author" value="${esc(book.author)}" /></div>
        <div class="field"><label>${isPdf ? "期刊 / 会议 / 课程出处" : "出版社"}</label><input id="ed-pub" value="${esc(isPdf ? book.venue : book.publisher)}" /></div>
        <div class="field"><label>${isPdf ? "发表年份" : "出版年"}</label><input id="ed-year" value="${book.year}" /></div>
        <div class="field"><label>${isPdf ? "DOI / arXiv 编号" : "ISBN"}</label><input id="ed-isbn" value="${esc(isPdf ? book.doi || "" : book.isbn || "")}" /></div>
        <div class="field"><label>阅读状态</label>
          <select id="ed-status">${Object.entries(STATUS_META)
            .map(
              ([k, v]) =>
                `<option value="${k}" ${book.status === k ? "selected" : ""}>${v.label}</option>`
            )
            .join("")}</select>
        </div>
        <div class="field"><label>标签（逗号分隔，支持层级 a/b）</label><input id="ed-tags" value="${esc(book.tags.join(", "))}" /></div>
        <div class="field full"><label>一句话备注 / 简介</label><textarea id="ed-summary" rows="2">${esc(book.summary)}</textarea></div>
      </div>
      <div style="font-size:11.5px;color:var(--ink3);display:flex;gap:12px;flex-wrap:wrap">
        <span>格式：${book.format.toUpperCase()}</span><span>原文件：${esc(book.fileName)}</span><span>${isPdf ? `页数：${book.pages} 页` : `章节：${book.chapterCount} 章`}</span><span>AI 索引：${book.indexed ? "已就绪" : "未建立"}</span>
      </div>
      <div class="dlg-foot">
        ${isPdf ? `<button class="btn outline" style="margin-right:auto" type="button" data-act="batch-bibtex">${icon("copy", 13)}复制 BibTeX</button>` : ""}
        <button class="btn" type="button" data-act="close-dlg">取消</button>
        <button class="btn primary" type="button" data-act="save-book-info" data-id="${book.id}">保存信息</button>
      </div>
    </div>
  </div>`;
}

function renderBatchDeleteDialog() {
  const targets = D.books.filter(b => S.selectedIds.has(b.id));
  const pdfCount = targets.filter(b => b.format === "pdf").length;
  const epubCount = targets.filter(b => b.format === "epub").length;
  const totalAnns = targets.reduce((sum, b) => sum + b.annCount, 0);
  const breakdown = [pdfCount ? `${pdfCount} 份 PDF` : "", epubCount ? `${epubCount} 本 EPUB` : ""]
    .filter(Boolean)
    .join(" + ");
  return `<div class="dlg-mask" data-act="close-dlg">
    <div class="dlg" onclick="event.stopPropagation()">
      <div class="dlg-head">
        <h2>确认删除 ${targets.length} 本电子书（${breakdown}）？</h2>
        <button class="icon-btn sm" type="button" data-act="close-dlg">${icon("x", 15)}</button>
      </div>
      <div class="bucket red">
        <strong>将一并移除：</strong>${targets.map(b => `《${esc(b.title)}》`).join("、")}，以及跨表关联的 <strong>${totalAnns} 条划线/批注</strong>、书签与 AI 索引。
      </div>
      <div class="bucket safe">
        <strong>将安全保留：</strong>已转为卡片、文章或白板的笔记正文不受影响；资料库 <code>resources</code> 目录之外的原始磁盘文件不会被删改。
      </div>
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close-dlg">取消</button>
        <button class="btn danger" type="button" data-act="confirm-batch-delete">确认删除 (${targets.length})</button>
      </div>
    </div>
  </div>`;
}

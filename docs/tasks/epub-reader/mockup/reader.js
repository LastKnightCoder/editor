// Reader Detail View: Breadcrumb, Left Panel (4 Tabs), Center EPUB Reading Well & Margin Column
function currentBook() {
  return D.books.find(b => b.id === S.readerBookId) || D.books[0];
}

function currentChapter() {
  return D.chapters.find(c => c.idx === S.chapterIdx) || D.chapters[2];
}

function renderLeftPanel() {
  const tabs = [
    ["toc", "目录"],
    ["anns", "标注"],
    ["marks", "书签"],
    ["links", "关联"],
  ];
  let body = "";
  if (S.leftTab === "toc") {
    const q = S.tocQuery.trim().toLowerCase();
    const rows = D.toc.filter(t => !q || t.title.toLowerCase().includes(q));
    body = `<label class="lp-search">${icon("search", 13)}<input id="toc-q" type="text" placeholder="筛选章节…" value="${esc(S.tocQuery)}" /></label>
      ${rows
        .map(
          t => `<button class="toc-row ${t.sub ? "sub" : ""} ${t.idx === S.chapterIdx && !t.sub ? "on" : ""}" type="button" data-act="jump-ch" data-ch="${t.idx}">
        <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.title)}</span>
        <span class="meta tabnum">${t.anns ? `● ${t.anns}` : Math.round(t.prog * 100) + "%"}</span>
      </button>`
        )
        .join("")}`;
  } else if (S.leftTab === "anns") {
    const list = D.annotations.filter(a => {
      if (S.annFilter === "all") return true;
      if (S.annFilter === "notes") return a.note.trim().length > 0;
      return a.color === S.annFilter;
    });
    body = `<div class="ann-filter">
        <button class="af-btn ${S.annFilter === "all" ? "on" : ""}" type="button" data-act="ann-filter" data-f="all">全部 ${D.annotations.length}</button>
        <button class="af-btn ${S.annFilter === "notes" ? "on" : ""}" type="button" data-act="ann-filter" data-f="notes">有笔记</button>
        ${Object.keys(COLOR_META)
          .map(
            c =>
              `<button class="fb-color" type="button" title="${COLOR_META[c].label}" data-act="ann-filter" data-f="${c}"><span class="swatch ${c} ${S.annFilter === c ? "active" : ""}"></span></button>`
          )
          .join("")}
        <span class="sp"></span>
        <button class="icon-btn sm" type="button" title="导出标注笔记…" data-act="open-export">${icon("download", 13)}</button>
      </div>
      ${
        list
          .map(
            a => `<div class="ann-card c-${a.color}" data-act="jump-ann" data-id="${a.id}">
        <div class="ann-quote">${esc(a.quote)}</div>
        ${a.note ? `<div class="ann-note">${esc(a.note)}</div>` : ""}
        <div class="ann-foot">
          <span class="tabnum">${Math.round(a.progress * 100)}%</span>
          <span>· ${esc(a.chapterTitle.split("·")[0].trim())}</span>
          <span class="ann-acts">
            <button class="btn sm" style="height:21px;padding:0 6px;font-size:11px" type="button" data-act="ann-to-card" data-id="${a.id}">转卡片</button>
            ${S.rightDock === "note" ? `<button class="btn sm accent-soft" style="height:21px;padding:0 6px;font-size:11px" type="button" data-act="excerpt-ann" data-id="${a.id}">摘入笔记</button>` : ""}
          </span>
        </div>
      </div>`
          )
          .join("") ||
        `<div style="padding:28px 8px;text-align:center;color:var(--ink3);font-size:12px">当前筛选下没有标注</div>`
      }`;
  } else if (S.leftTab === "marks") {
    body = `<div style="display:flex;justify-content:space-between;align-items:center;padding:0 4px 2px">
        <span style="font-size:11.5px;color:var(--ink3)">按 <kbd>B</kbd> 添加/取消当前书签</span>
        <button class="btn sm outline" type="button" data-act="toggle-bm">${icon("bookmark", 12)}加书签</button>
      </div>
      ${
        D.bookmarks
          .map(
            bm => `<div class="ann-card" style="border-left-color:var(--accent)" data-act="jump-ch" data-ch="${bm.chapterIdx}">
        <div style="font-size:12px;font-weight:600;color:var(--ink1)">${esc(bm.chapterTitle)}</div>
        <div class="ann-quote" style="color:var(--ink2)">${esc(bm.excerpt)}</div>
        <div class="ann-foot"><span class="tabnum">${Math.round(bm.progress * 100)}%</span><span>· ${bm.time}</span>
          <span class="sp"></span>
          <button class="icon-btn sm" type="button" title="移除书签" data-act="del-bm" data-id="${bm.id}">${icon("x", 12)}</button>
        </div>
      </div>`
          )
          .join("") ||
        `<div style="padding:28px 8px;text-align:center;color:var(--ink3);font-size:12px">还没有书签</div>`
      }`;
  } else {
    body = `<div style="font-size:11.5px;color:var(--ink3);padding:2px 4px">关联笔记与白板（entity_lineage）</div>
      <button class="toc-row ${S.rightDock === "note" ? "on" : ""}" type="button" data-act="open-dock" data-dock="note">${icon("pen", 14)}<span>${esc(D.companionDoc.title)}</span><span class="meta">文章</span></button>
      <button class="toc-row ${S.rightDock === "chat" ? "on" : ""}" type="button" data-act="open-dock" data-dock="chat">${icon("sparkles", 14)}<span>前 3 章阅读启发总结</span><span class="meta">对话</span></button>
      <div class="menu-sep"></div>
      <div style="display:flex;gap:6px;padding:4px 2px">
        <button class="btn sm outline" style="flex:1;justify-content:center" type="button" data-act="open-dock" data-dock="note">${icon("plus", 12)}关联文档</button>
        <button class="btn sm outline" style="flex:1;justify-content:center" type="button" data-act="toast-board">${icon("board", 12)}关联白板</button>
      </div>`;
  }

  return `<aside class="lp ${S.leftOpen ? "" : "off"}">
    <div class="lp-tabs">${tabs.map(([k, l]) => `<button class="${S.leftTab === k ? "on" : ""}" type="button" data-act="left-tab" data-tab="${k}">${l}</button>`).join("")}</div>
    <div class="lp-body">${body}</div>
  </aside>`;
}

function renderParagraphHTML(p, chIdx) {
  let html = esc(p.text.replace(/\*\*/g, ""));
  // Apply annotations belonging to this paragraph
  const anns = D.annotations.filter(a => a.chapterIdx === chIdx && a.paraId === p.id);
  for (const a of anns) {
    const q = esc(a.quote);
    if (html.includes(q)) {
      const active = S.activeAnnId === a.id ? "active" : "";
      html = html.replace(
        q,
        `<mark class="mk s-${a.style} c-${a.color} ${active}" data-act="click-ann" data-id="${a.id}">${q}</mark>`
      );
    }
  }
  // Apply active search query highlight
  if (S.findOpen && S.findQuery.trim()) {
    const fq = esc(S.findQuery.trim());
    html = html
      .split(fq)
      .join(`<span class="search-hit ${S.flashParaId === p.id ? "cur" : ""}">${fq}</span>`);
  }
  if (p.footnote) {
    html += `<button class="fn-ref" type="button" title="点击预读脚注 [${p.footnote.marker}]" data-act="open-fn" data-fn="${p.footnote.id}">[${p.footnote.marker}]</button>`;
  }
  return `<p class="book-p ${S.flashParaId === p.id ? "flash" : ""}" data-para="${p.id}">${html}</p>`;
}

function renderIllustrationFigure() {
  return `<figure class="book-fig" data-act="open-lightbox" title="点击查看大图 / 摘入笔记 / AI 解读">
    <span class="fig-hint">点击进灯箱 · 问 AI 解读</span>
    <svg viewBox="0 0 520 132" width="100%" style="display:block">
      <rect x="14" y="20" width="142" height="72" rx="10" fill="var(--surface)" stroke="var(--line1)" stroke-width="1.5"/>
      <text x="85" y="50" text-anchor="middle" fill="var(--ink1)" font-size="13" font-weight="650">头脑中的知识</text>
      <text x="85" y="70" text-anchor="middle" fill="var(--ink3)" font-size="11">概念模型 · 模糊记忆</text>
      <rect x="190" y="20" width="140" height="72" rx="10" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.5"/>
      <text x="260" y="50" text-anchor="middle" fill="var(--accent-text)" font-size="13" font-weight="650">意符与外部约束</text>
      <text x="260" y="70" text-anchor="middle" fill="var(--ink2)" font-size="11">示能 · 映射 · 反馈</text>
      <rect x="364" y="20" width="142" height="72" rx="10" fill="var(--surface)" stroke="var(--line1)" stroke-width="1.5"/>
      <text x="435" y="50" text-anchor="middle" fill="var(--ink1)" font-size="13" font-weight="650">精确行动</text>
      <text x="435" y="70" text-anchor="middle" fill="var(--ink3)" font-size="11">低负荷 · 零模式错误</text>
      <path d="M156 56 L188 56 M330 56 L362 56" stroke="var(--accent)" stroke-width="1.8" marker-end="none"/>
      <polygon points="188,56 181,52 181,60" fill="var(--accent)"/>
      <polygon points="362,56 355,52 355,60" fill="var(--accent)"/>
      <text x="260" y="114" text-anchor="middle" fill="var(--ink3)" font-size="11">图 3-1 · 内部认知与外界线索的协同闭环（EPUB 原生 SVG 插图）</text>
    </svg>
    <figcaption>点击插图可在灯箱缩放、复制图片、摘入右侧笔记或调用 AI 解读</figcaption>
  </figure>`;
}

function renderChapterBody(ch) {
  let out = `<div class="book-kicker">${esc(ch.kicker)}</div><h1 class="book-h1">${esc(ch.title)}</h1>`;
  ch.paragraphs.forEach((p, i) => {
    out += renderParagraphHTML(p, ch.idx);
    if (ch.hasFigure && i === 1) out += renderIllustrationFigure();
  });
  return out;
}

function renderPdfStubReader() {
  const book = currentBook();
  return `${renderSidebar(true)}
  <div class="main-col">
    <div class="rd-shell">
      <div class="rd-topbar">
        <button class="icon-btn sm" type="button" title="返回电子书" data-act="go-lib">${icon("left", 15)}</button>
        <button class="rd-crumb-btn" type="button" data-act="go-lib">电子书</button>
        <span style="color:var(--ink3)">/</span>
        <span class="fmt-tag pdf">PDF</span>
        <span class="rd-book-name">${esc(book.title)}</span>
        <button class="rd-status-pill" type="button" data-act="open-status-pop">
          <span class="sd ${book.status}"></span><span>${STATUS_META[book.status].label}</span>${icon("down", 12)}
        </button>
        <span class="sp"></span>
        <button class="btn sm accent-soft" type="button" data-act="open-book" data-id="101">${icon("bookOpen", 13)}切到 EPUB 演示书</button>
        <button class="icon-btn sm" type="button" title="PDF 信息" data-act="book-info" data-id="${book.id}">${icon("info", 15)}</button>
      </div>
      <section class="rd-paper">
        <div class="rd-well theme-paper" style="align-items:center;justify-content:center;padding:24px">
          <div class="book-frame" style="width:min(100%, 640px);flex-direction:column;padding:34px 40px;gap:14px">
            <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--ink3)">
              <span>现有 pdf-detail（EmbedPDF v3 固定版面阅读器）</span>
              <span class="tabnum">第 ${book.page || 1} / ${book.pages || 15} 页</span>
            </div>
            <h1 style="font-size:20px;line-height:1.35">${esc(book.title)}</h1>
            <div style="font-size:12.5px;color:var(--ink2)">${esc(book.author)} · ${esc(book.venue || "")} (${book.year}) ${book.doi ? `· <code>${esc(book.doi)}</code>` : ""}</div>
            <p style="font-size:13.5px;line-height:1.75;color:var(--ink1)">${esc(book.summary)}</p>
            <div style="padding:12px 14px;border-radius:10px;background:var(--well);font-size:12.5px;color:var(--ink2);line-height:1.65">
              PDF 与 EPUB 共享同一个侧栏入口 <strong>「电子书」</strong> 与合并标签树；点击 PDF 仍由现有 <code>pdf-detail</code>（EmbedPDF v3）零改动承接，仅顶栏面包屑统一返回 <strong>「电子书」</strong>。
            </div>
            <div style="display:flex;gap:8px;padding-top:6px">
              <button class="btn outline" type="button" data-act="go-lib">${icon("left", 14)}返回统一电子书库</button>
              <button class="btn primary" type="button" data-act="open-book" data-id="101">${icon("bookOpen", 14)}打开 EPUB 阅读器体验</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>`;
}

function renderReader() {
  if (currentBook().format === "pdf") return renderPdfStubReader();
  const book = currentBook();
  const ch = currentChapter();
  const isSpread = S.prefs.flow === "paginated" && S.prefs.spread;
  const canMargin = S.prefs.margin && !isSpread && !S.rightDock;
  const chNotes = D.annotations.filter(a => a.chapterIdx === ch.idx && a.note.trim());
  const isBookmarked = D.bookmarks.some(bm => bm.chapterIdx === ch.idx);
  const widthMap = { narrow: 580, medium: 680, wide: 780 };
  const baseW = isSpread ? 920 : widthMap[S.prefs.width] + (canMargin ? 228 : 0);

  const visibleChapters =
    S.prefs.flow === "scrolled" ? [D.chapters[1], D.chapters[2], D.chapters[3]] : [ch];

  const pinLane =
    !canMargin && !isSpread && chNotes.length
      ? `<div class="pin-lane">
    ${chNotes
      .map(
        (
          a,
          idx
        ) => `<button class="margin-pin c-${a.color}" style="top:${118 + idx * 96}px" type="button" data-act="open-note-card" data-id="${a.id}" title="点击编辑批注">
      ${icon("msg", 12)}
      <div class="pin-tip">
        <div style="font-size:11px;color:var(--ink3);margin-bottom:3px">${esc(a.quote.slice(0, 26))}…</div>
        <div>${esc(a.note)}</div>
      </div>
    </button>`
      )
      .join("")}
  </div>`
      : "";

  const marginCol = canMargin
    ? `<div class="margin-col">
    <div class="mc-head"><span>页边批注 (${chNotes.length})</span><button class="btn sm" style="height:20px;padding:0 5px;font-size:11px" type="button" data-act="toggle-margin">收起 M</button></div>
    ${
      chNotes
        .map(
          a => `<div class="mc-note c-${a.color}" data-act="open-note-card" data-id="${a.id}">
      <div class="mc-quote">「${esc(a.quote)}」</div>
      <div>${esc(a.note)}</div>
    </div>`
        )
        .join("") ||
      `<div style="font-size:11.5px;color:var(--ink3);line-height:1.6">本章暂无批注，选中文字按 <kbd>N</kbd> 添加</div>`
    }
  </div>`
    : "";

  return `${renderSidebar(true)}
  <div class="main-col">
    <div class="rd-shell">
      <div class="rd-topbar">
        <button class="icon-btn sm ${S.leftOpen ? "on" : ""}" type="button" title="左面板" data-act="toggle-left">${icon("panelLeft", 15)}</button>
        <button class="rd-crumb-btn" type="button" data-act="go-lib">电子书</button>
        <span style="color:var(--ink3)">/</span>
        <span class="rd-book-name">《${esc(book.title)}》</span>
        <button class="rd-status-pill" type="button" data-act="open-status-pop">
          <span class="sd ${book.status}"></span><span>${STATUS_META[book.status].label}</span>${icon("down", 12)}
        </button>
        <span class="sp"></span>
        <button class="icon-btn sm ${isBookmarked ? "on" : ""}" type="button" title="本章书签 (B)" data-act="toggle-bm">${icon(isBookmarked ? "bookmarkFill" : "bookmark", 15)}</button>
        <button class="icon-btn sm" type="button" title="电子书信息" data-act="book-info" data-id="${book.id}">${icon("info", 15)}</button>
      </div>
      <section class="rd-paper">
        ${renderLeftPanel()}
        <div class="rd-well theme-${S.prefs.theme}" id="rd-well">
          <div class="book-running-head">
            <span>${esc(ch.title)}</span>
            <span class="tabnum">${S.prefs.flow === "scrolled" ? "连续滚动" : isSpread ? "双栏对页" : "单页翻页"} · ${Math.round(ch.prog * 100)}%</span>
          </div>
          <div class="book-stage-scroll" id="book-stage">
            <div class="book-frame flow-${S.prefs.flow} ${isSpread ? "spread" : ""}" style="width:min(100%, ${baseW}px)">
              <article class="book-col font-${S.prefs.font}" id="book-article" style="font-size:${S.prefs.fontSize}px;line-height:${S.prefs.lineHeight}">
                ${visibleChapters.map(c => renderChapterBody(c)).join('<hr style="border:0;border-top:1px dashed var(--line1);margin:26px 0" />')}
                ${pinLane}
              </article>
              ${marginCol}
            </div>
            ${renderReaderOverlays()}
          </div>
          ${renderHud()}
        </div>
        ${renderRightDock()}
      </section>
    </div>
  </div>`;
}

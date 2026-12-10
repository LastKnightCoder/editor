// Interactive Controller, State Machine, Selection Handling & Keyboard Shortcuts
let D = createInitialData();
let S = createInitialState();

function createInitialState() {
  return {
    scene: "library",
    route: "library", // "library" | "reader"
    libFormat: "all", // "all" | "pdf" | "epub"
    libTag: null,
    libStatus: "all",
    libQuery: "",
    libLayout: "cover",
    selecting: false,
    selectedIds: new Set(),
    readerBookId: 101,
    chapterIdx: 2,
    leftOpen: true,
    leftTab: "toc",
    tocQuery: "",
    annFilter: "all",
    rightDock: null, // null | "note" | "chat"
    chatIncludeAnns: true,
    prefs: {
      flow: "paginated", // "paginated" | "scrolled"
      spread: false,
      theme: "paper", // "paper" | "white" | "green" | "night"
      font: "serif", // "serif" | "sans" | "kai"
      fontSize: 16,
      lineHeight: 1.8,
      width: "medium",
      margin: false,
      lastColor: "yellow",
      lastStyle: "highlight",
    },
    continuous: false,
    hudPop: null, // null | "aa" | "prog"
    activeAnnId: null,
    floatBar: null, // { mode: "selection"|"annotation", annId?, quote?, paraId?, top, left }
    noteCardId: null,
    quickAi: null, // { quote, action }
    footnote: null, // { id, title, body, pinned }
    findOpen: false,
    findQuery: "",
    jumpBack: null, // { chapterIdx, label }
    flashParaId: null,
    dialog: null, // null | { kind: "info"|"delete"|"lightbox"|"export", bookId? }
    pop: null, // null | { kind: "status", x, y }
  };
}

const $app = document.getElementById("app");
const $dlg = document.getElementById("dlg");
const $pop = document.getElementById("pop");
const $toast = document.getElementById("toast");
const $banner = document.getElementById("scene-banner");

function toast(msg, action) {
  const el = document.createElement("div");
  el.className = "toast-item";
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ""}`;
  if (action) {
    el.querySelector("button").onclick = () => {
      action.run();
      el.remove();
    };
  }
  $toast.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function flashParagraph(paraId) {
  S.flashParaId = paraId;
  render();
  setTimeout(() => {
    if (S.flashParaId === paraId) {
      S.flashParaId = null;
      render();
    }
  }, 1600);
}

function applyScene(name) {
  S.scene = name;
  S.hudPop = null;
  S.floatBar = null;
  S.noteCardId = null;
  S.quickAi = null;
  S.footnote = null;
  S.findOpen = false;
  S.dialog = null;
  S.pop = null;
  S.continuous = false;
  S.activeAnnId = null;
  S.jumpBack = null;

  if (name === "library") {
    S.route = "library";
    S.selecting = false;
    S.selectedIds.clear();
  } else if (name === "reader") {
    S.readerBookId = 101;
    S.route = "reader";
    S.chapterIdx = 2;
    S.leftOpen = true;
    S.leftTab = "anns";
    S.rightDock = null;
    S.prefs.flow = "paginated";
    S.prefs.spread = false;
    S.prefs.margin = true;
    S.activeAnnId = 501;
    S.floatBar = { mode: "annotation", annId: 501, top: 84, left: 168 };
  } else if (name === "typography") {
    S.readerBookId = 101;
    S.route = "reader";
    S.chapterIdx = 2;
    S.leftOpen = false;
    S.rightDock = null;
    S.prefs.margin = false;
    S.hudPop = "aa";
  } else if (name === "epub-native") {
    S.readerBookId = 101;
    S.route = "reader";
    S.chapterIdx = 2;
    S.leftOpen = true;
    S.leftTab = "toc";
    S.rightDock = null;
    S.prefs.flow = "paginated";
    S.prefs.spread = false;
    S.prefs.margin = false;
    S.findOpen = true;
    S.findQuery = "知识";
    S.footnote = { ...D.chapters[2].paragraphs[0].footnote, pinned: false };
    S.jumpBack = { chapterIdx: 0, label: "第 1 章 · 8%" };
  } else if (name === "companion") {
    S.readerBookId = 101;
    S.route = "reader";
    S.chapterIdx = 2;
    S.leftOpen = false;
    S.rightDock = "note";
    S.prefs.flow = "paginated";
    S.prefs.spread = false;
    S.prefs.margin = false;
    S.activeAnnId = 502;
    S.floatBar = { mode: "annotation", annId: 502, top: 200, left: 96 };
  } else if (name === "ai") {
    S.readerBookId = 101;
    S.route = "reader";
    S.chapterIdx = 2;
    S.leftOpen = false;
    S.rightDock = "chat";
    S.prefs.flow = "paginated";
    S.prefs.spread = false;
    S.prefs.margin = false;
    S.quickAi = { quote: D.annotations[0].quote, action: "explain" };
  }
  render();
}

function jumpToChapter(nextIdx, recordHistory = true) {
  const prevCh = currentChapter();
  if (recordHistory && nextIdx !== S.chapterIdx) {
    S.jumpBack = {
      chapterIdx: S.chapterIdx,
      label: `${prevCh.title.split("·")[0].trim()} · ${Math.round(prevCh.prog * 100)}%`,
    };
  }
  const target = D.chapters.find(c => c.idx === nextIdx) || D.chapters[0];
  S.chapterIdx = target.idx;
  S.floatBar = null;
  S.activeAnnId = null;
  const book = currentBook();
  book.progress = target.prog;
  book.lastChapter = target.title;
  if (target.prog >= 0.96 && book.status === "reading") {
    const prevStatus = book.status;
    book.status = "done";
    toast("已读至全书末章，自动标为「已读」", {
      label: "撤销",
      run: () => {
        book.status = prevStatus;
        render();
      },
    });
  }
  render();
}

function createAnnotationFromSelection(color, style) {
  if (!S.floatBar || S.floatBar.mode !== "selection") return null;
  const ch = currentChapter();
  const ann = {
    id: Date.now(),
    chapterIdx: ch.idx,
    chapterTitle: ch.title,
    paraId: S.floatBar.paraId || ch.paragraphs[0].id,
    cfi: `epubcfi(/6/${(ch.idx + 1) * 2}!/4/2/1:0)`,
    progress: ch.prog,
    quote: S.floatBar.quote,
    color: color || S.prefs.lastColor,
    style: style || S.prefs.lastStyle,
    note: "",
    time: "刚刚",
  };
  D.annotations.unshift(ann);
  currentBook().annCount = D.annotations.length;
  S.prefs.lastColor = ann.color;
  S.prefs.lastStyle = ann.style;
  S.activeAnnId = ann.id;
  S.floatBar = { mode: "annotation", annId: ann.id, top: S.floatBar.top, left: S.floatBar.left };
  return ann;
}

function excerptToCompanion(quote, chapterIdx, paraId, progress) {
  const book = currentBook();
  const ch = D.chapters.find(c => c.idx === chapterIdx) || currentChapter();
  D.companionDoc.blocks.push({
    type: "quote",
    text: quote,
    cite: {
      chapterIdx: ch.idx,
      paraId,
      label: `${book.title} · ${ch.title.split("·")[0].trim()} · ${Math.round((progress ?? ch.prog) * 100)}%`,
    },
    comment: "",
  });
  S.rightDock = "note";
  S.floatBar = null;
  toast(`已摘入《${D.companionDoc.title}》并附 CFI 回跳出处`);
  render();
}

function renderStatusPopover() {
  if (!S.pop || S.pop.kind !== "status") return "";
  const book = currentBook();
  return `<div class="pop-box" style="top:${S.pop.y}px;left:${S.pop.x}px;width:210px" onclick="event.stopPropagation()">
    ${Object.entries(STATUS_META)
      .map(
        ([k, v]) =>
          `<button class="menu-item ${book.status === k ? "on" : ""}" type="button" data-act="set-book-status" data-status="${k}"><span class="sd ${k}"></span><span>标为${v.label}</span></button>`
      )
      .join("")}
    <div class="menu-sep"></div>
    <button class="menu-item" type="button" data-act="book-info" data-id="${book.id}">${icon("info", 14)}<span>电子书信息与标签…</span></button>
  </div>`;
}

function render() {
  const b = SCENE_BANNERS[S.scene] || SCENE_BANNERS.library;
  $banner.innerHTML = `<span class="badge">${esc(b.badge)}</span><span>${esc(b.text)}</span>`;
  document
    .querySelectorAll("#scenes button")
    .forEach(btn => btn.classList.toggle("on", btn.dataset.scene === S.scene));

  $app.innerHTML = S.route === "library" ? renderLibrary() : renderReader();

  if (S.dialog?.kind === "info") {
    const book = D.books.find(x => x.id === S.dialog.bookId) || currentBook();
    $dlg.innerHTML = renderBookInfoDialog(book);
  } else if (S.dialog?.kind === "delete") {
    $dlg.innerHTML = renderBatchDeleteDialog();
  } else if (S.dialog?.kind === "lightbox") {
    $dlg.innerHTML = renderLightbox();
  } else if (S.dialog?.kind === "export") {
    $dlg.innerHTML = renderExportDialog();
  } else {
    $dlg.innerHTML = "";
  }
  $pop.innerHTML = renderStatusPopover();
}

// Event Delegation
document.addEventListener("click", e => {
  const btn = e.target.closest("[data-act]");
  if (!btn) {
    if (S.floatBar || S.hudPop || S.pop) {
      S.floatBar = null;
      S.hudPop = null;
      S.pop = null;
      S.activeAnnId = null;
      render();
    }
    return;
  }
  const act = btn.dataset.act;
  e.stopPropagation();

  if (act === "go-lib") {
    S.route = "library";
    S.scene = "library";
    S.pop = null;
    render();
    return;
  }
  if (act === "lib-format") {
    S.libFormat = btn.dataset.format;
    render();
    return;
  }
  if (act === "lib-tag") {
    S.libTag = S.libTag === btn.dataset.tag ? null : btn.dataset.tag;
    render();
    return;
  }
  if (act === "lib-status") {
    S.libStatus = btn.dataset.status;
    render();
    return;
  }
  if (act === "lib-layout") {
    S.libLayout = btn.dataset.layout;
    render();
    return;
  }
  if (act === "toggle-select") {
    S.selecting = !S.selecting;
    if (!S.selecting) S.selectedIds.clear();
    render();
    return;
  }
  if (act === "book-toggle") {
    const id = Number(btn.dataset.id);
    if (S.selectedIds.has(id)) S.selectedIds.delete(id);
    else S.selectedIds.add(id);
    render();
    return;
  }
  if (act === "book-click") {
    const id = Number(btn.dataset.id);
    if (S.selecting || e.metaKey || e.ctrlKey) {
      S.selecting = true;
      if (S.selectedIds.has(id)) S.selectedIds.delete(id);
      else S.selectedIds.add(id);
      render();
      return;
    }
    openBookInReader(id);
    return;
  }
  if (act === "open-book") {
    openBookInReader(Number(btn.dataset.id));
    return;
  }
  if (act === "book-info") {
    S.pop = null;
    S.dialog = { kind: "info", bookId: Number(btn.dataset.id) };
    render();
    return;
  }
  if (act === "close-dlg") {
    S.dialog = null;
    render();
    return;
  }
  if (act === "save-book-info") {
    const book = D.books.find(x => x.id === Number(btn.dataset.id));
    if (book) {
      book.title = document.getElementById("ed-title").value.trim() || book.title;
      book.author = document.getElementById("ed-author").value.trim();
      const pubVal = document.getElementById("ed-pub").value.trim();
      const idVal = document.getElementById("ed-isbn").value.trim();
      if (book.format === "pdf") {
        book.venue = pubVal;
        book.doi = idVal;
      } else {
        book.publisher = pubVal;
        book.isbn = idVal;
      }
      book.year = Number(document.getElementById("ed-year").value) || book.year;
      book.status = document.getElementById("ed-status").value;
      book.tags = document
        .getElementById("ed-tags")
        .value.split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);
      book.summary = document.getElementById("ed-summary").value.trim();
    }
    S.dialog = null;
    toast("已保存书目信息（未修改 update_time，阅读器无重载）");
    render();
    return;
  }
  if (act === "batch-all") {
    const list = filteredBooks();
    const allIn = list.length > 0 && list.every(b => S.selectedIds.has(b.id));
    if (allIn) S.selectedIds.clear();
    else list.forEach(b => S.selectedIds.add(b.id));
    render();
    return;
  }
  if (act === "batch-tag") {
    D.books.forEach(b => {
      if (S.selectedIds.has(b.id) && !b.tags.includes("精读")) b.tags.push("精读");
    });
    toast(`已为 ${S.selectedIds.size} 本电子书添加标签「精读」`);
    render();
    return;
  }
  if (act === "batch-status") {
    const st = btn.dataset.status;
    D.books.forEach(b => {
      if (S.selectedIds.has(b.id)) b.status = st;
    });
    toast(`已将 ${S.selectedIds.size} 本电子书设为「${STATUS_META[st].label}」`);
    S.selecting = false;
    S.selectedIds.clear();
    render();
    return;
  }
  if (act === "batch-index") {
    D.books.forEach(b => {
      if (S.selectedIds.has(b.id)) b.indexed = true;
    });
    toast(`已按格式分别入队 AI 索引（PDF 按页抽取 / EPUB 按章抽取）`);
    render();
    return;
  }
  if (act === "batch-bibtex") {
    toast("已复制选中 PDF 的 BibTeX 引用到剪贴板");
    return;
  }
  if (act === "batch-delete") {
    S.dialog = { kind: "delete" };
    render();
    return;
  }
  if (act === "confirm-batch-delete") {
    const n = S.selectedIds.size;
    D.books = D.books.filter(b => !S.selectedIds.has(b.id));
    S.selectedIds.clear();
    S.selecting = false;
    S.dialog = null;
    toast(`已删除 ${n} 本电子书及其批注（已派生卡片与文章不受影响）`);
    render();
    return;
  }
  if (act === "open-import") {
    const tagHint = S.libTag ? `（自动继承标签「${S.libTag}」）` : "";
    D.books.unshift({
      id: Date.now(),
      format: "epub",
      title: "深入理解计算机系统",
      author: "Randal E. Bryant",
      publisher: "机械工业出版社",
      year: 2016,
      isbn: "978-7-111-54493-7",
      language: "zh-CN",
      fileName: "CSAPP-3e.epub",
      tags: S.libTag ? [S.libTag] : ["技术/系统设计"],
      status: "unread",
      progress: 0,
      lastChapter: "尚未开始",
      chapterCount: 12,
      annCount: 0,
      indexed: false,
      lastOpen: "刚刚导入",
      summary: "已自动从 OPF 提取书目元信息与封面，SHA-256 查重通过。",
      cover: "linear-gradient(155deg, #4b736f 0%, #2a4845 100%)",
      series: "CSAPP",
    });
    toast(`已按格式自动分流导入《深入理解计算机系统》并提取 OPF 元信息${tagHint}`);
    render();
    return;
  }

  // Reader Actions
  if (act === "toggle-left") {
    S.leftOpen = !S.leftOpen;
    render();
    return;
  }
  if (act === "left-tab") {
    S.leftTab = btn.dataset.tab;
    S.leftOpen = true;
    render();
    return;
  }
  if (act === "ann-filter") {
    S.annFilter = btn.dataset.f;
    render();
    return;
  }
  if (act === "open-status-pop") {
    const r = btn.getBoundingClientRect();
    const w = document.getElementById("win").getBoundingClientRect();
    S.pop =
      S.pop?.kind === "status"
        ? null
        : { kind: "status", x: r.left - w.left, y: r.bottom - w.top + 6 };
    render();
    return;
  }
  if (act === "set-book-status") {
    currentBook().status = btn.dataset.status;
    S.pop = null;
    toast(`阅读状态已更新为「${STATUS_META[btn.dataset.status].label}」`);
    render();
    return;
  }
  if (act === "jump-ch") {
    S.hudPop = null;
    jumpToChapter(Number(btn.dataset.ch));
    return;
  }
  if (act === "prev-ch" || act === "next-ch") {
    const i = D.chapters.findIndex(c => c.idx === S.chapterIdx);
    const next =
      D.chapters[Math.max(0, Math.min(D.chapters.length - 1, i + (act === "next-ch" ? 1 : -1)))];
    jumpToChapter(next.idx, false);
    return;
  }
  if (act === "jump-back") {
    if (S.jumpBack) {
      const t = S.jumpBack.chapterIdx;
      S.jumpBack = null;
      jumpToChapter(t, false);
    }
    return;
  }
  if (act === "jump-ann") {
    const ann = D.annotations.find(a => a.id === Number(btn.dataset.id));
    if (ann) {
      jumpToChapter(ann.chapterIdx);
      S.activeAnnId = ann.id;
      flashParagraph(ann.paraId);
    }
    return;
  }
  if (act === "jump-cite") {
    jumpToChapter(Number(btn.dataset.ch));
    flashParagraph(btn.dataset.para);
    return;
  }
  if (act === "click-ann") {
    const id = Number(btn.dataset.id);
    S.activeAnnId = id;
    const r = btn.getBoundingClientRect();
    const st = document.getElementById("book-stage").getBoundingClientRect();
    S.floatBar = {
      mode: "annotation",
      annId: id,
      top: Math.max(12, r.top - st.top + document.getElementById("book-stage").scrollTop - 46),
      left: Math.max(16, Math.min(st.width - 390, r.left - st.left)),
    };
    S.hudPop = null;
    render();
    return;
  }
  if (act === "fb-color") {
    const color = btn.dataset.color;
    S.prefs.lastColor = color;
    if (S.floatBar?.mode === "selection") {
      createAnnotationFromSelection(color, S.prefs.lastStyle);
      toast(`已添加${COLOR_META[color].label}标注`);
    } else if (S.floatBar?.annId) {
      const a = D.annotations.find(x => x.id === S.floatBar.annId);
      if (a) a.color = color;
    }
    render();
    return;
  }
  if (act === "fb-style") {
    const style = btn.dataset.style;
    S.prefs.lastStyle = style;
    if (S.floatBar?.mode === "selection") {
      createAnnotationFromSelection(S.prefs.lastColor, style);
    } else if (S.floatBar?.annId) {
      const a = D.annotations.find(x => x.id === S.floatBar.annId);
      if (a) a.style = style;
    }
    render();
    return;
  }
  if (act === "fb-note") {
    let id = S.floatBar?.annId;
    if (S.floatBar?.mode === "selection") id = createAnnotationFromSelection()?.id;
    if (id) {
      S.noteCardId = id;
      S.floatBar = null;
      render();
      document.getElementById("nc-input")?.focus();
    }
    return;
  }
  if (act === "fb-card" || act === "ann-to-card") {
    const a =
      act === "ann-to-card"
        ? D.annotations.find(x => x.id === Number(btn.dataset.id))
        : D.annotations.find(x => x.id === S.floatBar?.annId);
    S.floatBar = null;
    toast(`已生成原子卡片（附出处：${(a?.chapterTitle || currentChapter().title).split("·")[0]}）`);
    render();
    return;
  }
  if (act === "fb-excerpt" || act === "excerpt-ann") {
    const a =
      act === "excerpt-ann"
        ? D.annotations.find(x => x.id === Number(btn.dataset.id))
        : D.annotations.find(x => x.id === S.floatBar?.annId);
    const quote = a ? a.quote : S.floatBar?.quote;
    if (quote)
      excerptToCompanion(
        quote,
        a ? a.chapterIdx : S.chapterIdx,
        a ? a.paraId : S.floatBar?.paraId,
        a?.progress
      );
    return;
  }
  if (act === "fb-ai") {
    const a = D.annotations.find(x => x.id === S.floatBar?.annId);
    S.quickAi = { quote: a?.quote || S.floatBar?.quote || "", action: "explain" };
    S.floatBar = null;
    render();
    return;
  }
  if (act === "fb-copy") {
    S.floatBar = null;
    toast("已复制原文到剪贴板");
    render();
    return;
  }
  if (act === "fb-del") {
    const id = S.floatBar?.annId;
    const removed = D.annotations.find(x => x.id === id);
    if (removed) {
      D.annotations = D.annotations.filter(x => x.id !== id);
      currentBook().annCount = D.annotations.length;
      S.floatBar = null;
      S.activeAnnId = null;
      toast("已删除标注", {
        label: "撤销",
        run: () => {
          D.annotations.unshift(removed);
          currentBook().annCount = D.annotations.length;
          render();
        },
      });
      render();
    }
    return;
  }

  // NoteCard, QuickAi, Footnote, Find, HUD & Popovers
  if (act === "open-note-card") {
    S.noteCardId = Number(btn.dataset.id);
    S.floatBar = null;
    render();
    document.getElementById("nc-input")?.focus();
    return;
  }
  if (act === "close-note-card") {
    S.noteCardId = null;
    render();
    return;
  }
  if (act === "save-note-card") {
    const a = D.annotations.find(x => x.id === Number(btn.dataset.id));
    if (a) a.note = document.getElementById("nc-input")?.value.trim() || "";
    S.noteCardId = null;
    toast("批注已实时保存到 ebook_annotations");
    render();
    return;
  }
  if (act === "qa-tab") {
    if (S.quickAi) S.quickAi.action = btn.dataset.action;
    render();
    return;
  }
  if (act === "close-qa") {
    S.quickAi = null;
    render();
    return;
  }
  if (act === "qa-copy") {
    toast("已复制 AI 解读内容");
    return;
  }
  if (act === "qa-save-note") {
    const target = D.annotations.find(a => a.quote === S.quickAi?.quote) || D.annotations[0];
    if (target)
      target.note =
        (target.note ? target.note + "\n" : "") +
        "[AI 解读] 分布式认知强调把可操作线索留在外界意符中，减少记忆负担。";
    S.quickAi = null;
    S.prefs.margin = true;
    S.rightDock = null;
    toast("已存入本书批注并展开页边对照");
    render();
    return;
  }
  if (act === "qa-to-chat") {
    D.chatMessages.push({ role: "user", text: `继续深入讨论：「${S.quickAi?.quote || ""}」` });
    D.chatMessages.push({
      role: "ai",
      html: `<p>已带入刚才的选区与 AI 解读。你可以在这里继续追问作者在后续章节中如何用「四类约束」落地这一原则 <button class="chat-cite" data-act="jump-cite" data-ch="3" data-para="p4-1">第 4 章 · 56%</button>。</p>`,
    });
    S.quickAi = null;
    S.rightDock = "chat";
    render();
    return;
  }
  if (act === "open-fn") {
    const fn = currentChapter()
      .paragraphs.map(p => p.footnote)
      .find(f => f && f.id === btn.dataset.fn);
    if (fn) S.footnote = { ...fn, pinned: false };
    render();
    return;
  }
  if (act === "pin-fn") {
    if (S.footnote) S.footnote.pinned = !S.footnote.pinned;
    render();
    return;
  }
  if (act === "close-fn") {
    S.footnote = null;
    render();
    return;
  }
  if (act === "jump-fn-end") {
    S.footnote = null;
    jumpToChapter(6, true);
    toast("已跳至文末注释区，点击底栏左侧「返回」回到原文");
    return;
  }

  if (act === "toggle-hud-pop") {
    S.hudPop = S.hudPop === btn.dataset.pop ? null : btn.dataset.pop;
    S.floatBar = null;
    render();
    return;
  }
  if (act === "set-flow") {
    const f = btn.dataset.flow;
    if (f === "scrolled") {
      S.prefs.flow = "scrolled";
      S.prefs.spread = false;
    } else {
      S.prefs.flow = "paginated";
      S.prefs.spread = f === "spread";
    }
    render();
    return;
  }
  if (act === "set-theme") {
    S.prefs.theme = btn.dataset.theme;
    render();
    return;
  }
  if (act === "set-font") {
    S.prefs.font = btn.dataset.font;
    render();
    return;
  }
  if (act === "font-size") {
    S.prefs.fontSize = Math.max(14, Math.min(24, S.prefs.fontSize + Number(btn.dataset.delta)));
    render();
    return;
  }
  if (act === "set-width") {
    S.prefs.width = btn.dataset.w;
    render();
    return;
  }
  if (act === "toggle-cont") {
    S.continuous = !S.continuous;
    S.floatBar = null;
    render();
    return;
  }
  if (act === "cont-color") {
    S.prefs.lastColor = btn.dataset.color;
    render();
    return;
  }
  if (act === "cont-style") {
    S.prefs.lastStyle = btn.dataset.style;
    render();
    return;
  }
  if (act === "toggle-margin") {
    if (S.prefs.flow === "paginated" && S.prefs.spread) {
      toast("双栏对页时自动使用页边图钉；切换单页可展开页边栏");
      return;
    }
    S.prefs.margin = !S.prefs.margin;
    if (S.prefs.margin && S.rightDock) S.rightDock = null;
    render();
    return;
  }
  if (act === "toggle-find") {
    S.findOpen = !S.findOpen;
    render();
    if (S.findOpen) document.getElementById("find-q")?.focus();
    return;
  }
  if (act === "close-find") {
    S.findOpen = false;
    S.findQuery = "";
    render();
    return;
  }
  if (act === "toggle-bm") {
    const ch = currentChapter();
    const idx = D.bookmarks.findIndex(b => b.chapterIdx === ch.idx);
    if (idx >= 0) {
      D.bookmarks.splice(idx, 1);
      toast("已移除本章书签");
    } else {
      D.bookmarks.unshift({
        id: Date.now(),
        chapterIdx: ch.idx,
        chapterTitle: ch.title,
        cfi: "epubcfi(/6/6!/4/2/1:0)",
        excerpt: ch.paragraphs[0].text.slice(0, 36) + "…",
        progress: ch.prog,
        time: "刚刚",
      });
      toast("已添加当前位置书签 (B)");
    }
    render();
    return;
  }
  if (act === "del-bm") {
    D.bookmarks = D.bookmarks.filter(b => b.id !== Number(btn.dataset.id));
    render();
    return;
  }
  if (act === "open-dock") {
    S.rightDock = S.rightDock === btn.dataset.dock ? null : btn.dataset.dock;
    S.hudPop = null;
    render();
    return;
  }
  if (act === "close-dock") {
    S.rightDock = null;
    render();
    return;
  }
  if (act === "toast-board") {
    toast("右侧将打开 WhiteboardDock，选中文字可直接「直落右侧白板」");
    return;
  }
  if (act === "toggle-chat-anns") {
    S.chatIncludeAnns = !S.chatIncludeAnns;
    render();
    return;
  }
  if (act === "append-doc-p") {
    const inp = document.getElementById("note-quick-add");
    if (inp && inp.value.trim()) {
      D.companionDoc.blocks.push({ type: "p", text: inp.value.trim() });
      render();
    }
    return;
  }
  if (act === "send-chat") {
    const inp = document.getElementById("chat-input");
    if (inp && inp.value.trim()) {
      const q = inp.value.trim();
      D.chatMessages.push({ role: "user", text: q });
      D.chatMessages.push({
        role: "ai",
        html: `<p>结合《${esc(currentBook().title)}》当前章节${S.chatIncludeAnns ? `与你的 ${D.annotations.length} 条标注` : ""}：这一观点在 <button class="chat-cite" data-act="jump-cite" data-ch="2" data-para="p3-3">第 3 章 · 37%</button> 有直接呼应——优先把高频上下文放在视线内，低频设置收进弹层。</p>`,
      });
      render();
    }
    return;
  }
  if (act === "open-lightbox") {
    S.dialog = { kind: "lightbox" };
    render();
    return;
  }
  if (act === "lb-copy") {
    toast("已复制插图 PNG 到剪贴板");
    return;
  }
  if (act === "lb-excerpt") {
    S.dialog = null;
    excerptToCompanion("[插图] 图 3-1 · 内部认知与外界线索的协同闭环", 2, "p3-2", 0.35);
    return;
  }
  if (act === "lb-ai") {
    S.dialog = null;
    S.rightDock = "chat";
    D.chatMessages.push({
      role: "user",
      text: "解读插图《图 3-1 · 内部认知与外界线索的协同闭环》",
    });
    D.chatMessages.push({
      role: "ai",
      html: `<p>这张示意图展示了诺曼的核心链路：读者头脑中的<strong>概念模型</strong>并不需要完全精确，只要界面提供清晰的<strong>意符与外部约束</strong>（如示能、自然映射与即时反馈），就能稳定产出低负荷、零模式错误的精确行动 <button class="chat-cite" data-act="jump-cite" data-ch="2" data-para="p3-2">第 3 章 · 35%</button>。</p>`,
    });
    render();
    return;
  }
  if (act === "open-export") {
    S.dialog = { kind: "export" };
    render();
    return;
  }
  if (act === "export-copy") {
    S.dialog = null;
    toast("已复制按章节聚合的 Markdown 标注笔记");
    render();
    return;
  }
  if (act === "export-article") {
    S.dialog = null;
    toast("已生成新文章《设计心理学 · 标注笔记》并记录 entity_lineage");
    render();
    return;
  }
});

function openBookInReader(id) {
  const b = D.books.find(x => x.id === id) || D.books[0];
  const prev = b.status;
  S.readerBookId = b.id;
  S.route = "reader";
  S.scene = "reader";
  S.chapterIdx = 2;
  S.leftOpen = true;
  S.leftTab = "toc";
  S.rightDock = null;
  S.floatBar = null;
  if (b.status === "unread") {
    b.status = "reading";
    if (b.format === "pdf") {
      b.page = 1;
      b.progress = 1 / (b.pages || 15);
      b.lastChapter = `第 1 / ${b.pages || 15} 页`;
    } else {
      b.progress = 0.08;
      b.lastChapter = D.chapters[0].title;
      S.chapterIdx = 0;
    }
    toast(`首次打开《${b.title}》，已自动标为「在读」`, {
      label: "撤销",
      run: () => {
        b.status = prev;
        b.progress = 0;
        if (b.format === "pdf") b.page = 0;
        render();
      },
    });
  }
  render();
}

// Live Input & Range Sliders
function preserveInput(id, setter, val) {
  setter(val);
  render();
  const el = document.getElementById(id);
  if (el) {
    el.focus();
    el.setSelectionRange(val.length, val.length);
  }
}

document.addEventListener("input", e => {
  if (e.target.id === "lib-q") {
    preserveInput("lib-q", v => (S.libQuery = v), e.target.value);
    return;
  }
  if (e.target.id === "toc-q") {
    preserveInput("toc-q", v => (S.tocQuery = v), e.target.value);
    return;
  }
  if (e.target.id === "find-q") {
    preserveInput("find-q", v => (S.findQuery = v), e.target.value);
    return;
  }
  const rk = e.target.dataset.range;
  if (rk === "fontSize") {
    S.prefs.fontSize = Number(e.target.value);
    render();
  } else if (rk === "lineHeight") {
    S.prefs.lineHeight = Number(e.target.value) / 10;
    render();
  } else if (rk === "chapterPos") {
    const ch = D.chapters[Number(e.target.value)];
    if (ch) jumpToChapter(ch.idx, false);
  }
});

// Real Text Selection inside Book Prose
document.addEventListener("mouseup", () => {
  if (S.route !== "reader") return;
  const sel = window.getSelection();
  const txt = sel ? sel.toString().trim() : "";
  if (txt.length < 3) return;
  const article = document.getElementById("book-article");
  if (!article || !sel.anchorNode || !article.contains(sel.anchorNode)) return;
  const paraEl = (
    sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement
  )?.closest("[data-para]");
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  const stage = document.getElementById("book-stage");
  const st = stage.getBoundingClientRect();
  const top = Math.max(12, rect.top - st.top + stage.scrollTop - 46);
  const left = Math.max(16, Math.min(st.width - 390, rect.left - st.left));

  S.floatBar = {
    mode: "selection",
    quote: txt.slice(0, 60),
    paraId: paraEl?.dataset.para || "p3-4",
    top,
    left,
  };
  if (S.continuous) {
    createAnnotationFromSelection(S.prefs.lastColor, S.prefs.lastStyle);
    S.floatBar = null;
    sel.removeAllRanges();
    toast(
      `连续划线：已添加${COLOR_META[S.prefs.lastColor].label}${STYLE_META[S.prefs.lastStyle].label}`
    );
  }
  render();
});

// Keyboard Shortcuts (matching PDF muscle memory)
document.addEventListener("keydown", e => {
  const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (e.key === "Escape") {
    if (S.dialog) S.dialog = null;
    else if (S.noteCardId) S.noteCardId = null;
    else if (S.quickAi) S.quickAi = null;
    else if (S.floatBar) {
      S.floatBar = null;
      S.activeAnnId = null;
    } else if (S.hudPop) S.hudPop = null;
    else if (S.findOpen) S.findOpen = false;
    else if (S.continuous) S.continuous = false;
    else if (S.selecting) {
      S.selecting = false;
      S.selectedIds.clear();
    }
    render();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && S.noteCardId) {
    const a = D.annotations.find(x => x.id === S.noteCardId);
    if (a) a.note = document.getElementById("nc-input")?.value.trim() || "";
    S.noteCardId = null;
    toast("批注已保存 (⌘↵)");
    render();
    return;
  }
  if (e.key === "Enter" && !e.isComposing) {
    if (document.activeElement?.id === "note-quick-add") {
      e.preventDefault();
      document.querySelector('[data-act="append-doc-p"]')?.click();
      return;
    }
    if (document.activeElement?.id === "chat-input") {
      e.preventDefault();
      document.querySelector('[data-act="send-chat"]')?.click();
      return;
    }
  }
  if (inInput) return;
  if (S.route === "reader") {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      S.findOpen = !S.findOpen;
      render();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
      e.preventDefault();
      S.rightDock = S.rightDock === "chat" ? null : "chat";
      render();
      return;
    }
    if (e.key.toLowerCase() === "a") {
      S.continuous = !S.continuous;
      render();
      return;
    }
    if (e.key.toLowerCase() === "m") {
      S.prefs.margin = !S.prefs.margin;
      if (S.prefs.margin) S.rightDock = null;
      render();
      return;
    }
    if (e.key.toLowerCase() === "d") {
      S.prefs.flow = "paginated";
      S.prefs.spread = !S.prefs.spread;
      render();
      return;
    }
    if (e.key.toLowerCase() === "b") {
      document.querySelector('[data-act="toggle-bm"]')?.click();
      return;
    }
  }
});

// Top Doc Header Controls
document.querySelectorAll("#scenes button").forEach(btn => {
  btn.onclick = () => applyScene(btn.dataset.scene);
});
document.getElementById("btn-mode").onclick = function () {
  const html = document.documentElement;
  const dark = html.dataset.mode === "dark";
  html.dataset.mode = dark ? "light" : "dark";
  this.textContent = dark ? "深色" : "浅色";
};
document.getElementById("btn-reset").onclick = () => {
  D = createInitialData();
  const curScene = S.scene;
  S = createInitialState();
  applyScene(curScene);
  toast("演示数据已重置");
};

applyScene("library");

// Reader Overlays: FloatToolbar, NoteCard, QuickAiBubble, FootnoteCard, FindBar, HUD, Aa, Progress, Lightbox, Export
function renderFloatToolbar() {
  if (!S.floatBar) return "";
  const isExisting = S.floatBar.mode === "annotation";
  const ann = isExisting ? D.annotations.find(a => a.id === S.floatBar.annId) : null;
  const activeColor = ann ? ann.color : S.prefs.lastColor;
  const activeStyle = ann ? ann.style : S.prefs.lastStyle;
  const styles = Object.entries(STYLE_META);

  return `<div class="float-bar" style="top:${S.floatBar.top}px;left:${S.floatBar.left}px" onclick="event.stopPropagation()">
    ${Object.keys(COLOR_META)
      .map(
        c => `<button class="fb-color" type="button" title="${COLOR_META[c].label}" data-act="fb-color" data-color="${c}">
      <span class="swatch ${c} ${isExisting && activeColor === c ? "active" : ""}"></span>
    </button>`
      )
      .join("")}
    <span class="sep-v"></span>
    ${styles.map(([k, m]) => `<button class="icon-btn sm ${activeStyle === k ? "on" : ""}" type="button" title="${m.label}" data-act="fb-style" data-style="${k}">${icon(m.icon, 14)}</button>`).join("")}
    <span class="sep-v"></span>
    <button class="fb-btn" type="button" title="写笔记 (N)" data-act="fb-note">${icon("note", 14)}<span>写笔记</span></button>
    <button class="fb-btn" type="button" title="转为卡片 (C)" data-act="fb-card">${icon("layers", 14)}<span>转为卡片</span></button>
    ${S.rightDock === "note" ? `<button class="fb-btn accent" type="button" data-act="fb-excerpt">${icon("quote", 13)}<span>摘入「读书笔记」</span></button>` : ""}
    <button class="fb-btn" type="button" title="问 AI (Q)" data-act="fb-ai">${icon("sparkles", 14)}<span>问 AI</span></button>
    <button class="icon-btn sm" type="button" title="复制原文" data-act="fb-copy">${icon("copy", 14)}</button>
    ${isExisting ? `<button class="fb-btn danger" type="button" title="删除标注" data-act="fb-del">${icon("trash", 14)}</button>` : ""}
  </div>`;
}

function renderNoteCard() {
  if (!S.noteCardId) return "";
  const ann = D.annotations.find(a => a.id === S.noteCardId);
  if (!ann) return "";
  return `<div class="note-card" style="top:148px;right:26px" onclick="event.stopPropagation()">
    <div class="nc-quote" style="border-left-color:var(--hl-${ann.color}-ink)">${esc(ann.quote)}</div>
    <textarea class="nc-edit" id="nc-input" placeholder="写下你的想法、追问或与其它章节的联系…">${esc(ann.note)}</textarea>
    <div class="nc-foot">
      <span class="tabnum">${Math.round(ann.progress * 100)}% · ${esc(ann.chapterTitle.split("·")[0])}</span>
      <span class="sp"></span>
      <button class="btn sm" type="button" data-act="close-note-card">取消</button>
      <button class="btn sm primary" type="button" data-act="save-note-card" data-id="${ann.id}">保存 ⌘↵</button>
    </div>
  </div>`;
}

function renderQuickAiBubble() {
  if (!S.quickAi) return "";
  const replies = {
    explain: `<p><strong>核心含义：</strong>诺曼这里强调的是「分布式认知」——优秀工具不需要用户死记操作手册，而是把可操作线索（意符）和防错机制（约束）直接嵌在界面中。</p><p><strong>放到 EPUB 阅读场景：</strong>字体面板的实时预览、脚注悬停预读与页边彩色图钉，都是把信息留在「外界」而非加重读者记忆负担的实践。</p>`,
    translate: `<p><strong>English Translation:</strong> Most of the knowledge required for everyday interaction is embedded directly in the external world rather than memorized in complete detail inside the head.</p>`,
    summarize: `<p>• 人的精确操作依赖外部线索而非完美记忆。<br/>• 外界意符与头脑概念模型一致时，体验最为顺畅。<br/>• 软件设计应减少隐蔽规则，用可见状态替代记忆。</p>`,
  };
  const actionTitle =
    { explain: "解释", translate: "翻译", summarize: "概括要点" }[S.quickAi.action] || "解释";
  return `<div class="quick-ai" style="top:214px;left:50%;transform:translateX(-50%)" onclick="event.stopPropagation()">
    <div class="qa-head">
      ${icon("sparkles", 14)}<b>${actionTitle}</b><span>· 默认对话模型</span>
      <span class="sp"></span>
      <div class="qa-tabs">
        ${[
          ["explain", "解释"],
          ["translate", "翻译"],
          ["summarize", "概括要点"],
        ]
          .map(
            ([k, l]) =>
              `<button class="af-btn ${S.quickAi.action === k ? "on" : ""}" type="button" data-act="qa-tab" data-action="${k}">${l}</button>`
          )
          .join("")}
      </div>
      <button class="icon-btn sm" type="button" data-act="close-qa">${icon("x", 13)}</button>
    </div>
    <div class="qa-body">${replies[S.quickAi.action] || replies.explain}</div>
    <div class="qa-foot">
      <button class="btn sm" type="button" data-act="qa-copy">${icon("copy", 12)}复制</button>
      <button class="btn sm accent-soft" type="button" data-act="qa-save-note">${icon("note", 12)}存为页边批注</button>
      <span class="sp"></span>
      <button class="btn sm" type="button" data-act="qa-to-chat">转入右侧深聊 ${icon("arrowUpRight", 12)}</button>
    </div>
  </div>`;
}

function renderFootnoteCard() {
  if (!S.footnote) return "";
  const fn = S.footnote;
  return `<div class="fn-card ${fn.pinned ? "pinned" : ""}" style="top:154px;left:130px" onclick="event.stopPropagation()">
    <div class="fn-head">
      <span style="font-weight:650;color:var(--accent-text)">${esc(fn.title)}</span>
      <span class="sp"></span>
      <button class="icon-btn sm ${fn.pinned ? "on" : ""}" type="button" title="${fn.pinned ? "取消钉住" : "钉住到右上角对照"}" data-act="pin-fn">${icon("pin", 13)}</button>
      <button class="icon-btn sm" type="button" title="关闭" data-act="close-fn">${icon("x", 13)}</button>
    </div>
    <div class="fn-body">${esc(fn.body)}</div>
    <div class="fn-foot">
      <span>由 foliate-js footnotes.js 自动识别</span>
      <button class="btn sm accent-soft" type="button" data-act="jump-fn-end">跳到文末原注 →</button>
    </div>
  </div>`;
}

function renderFindBar() {
  if (!S.findOpen) return "";
  const q = S.findQuery.trim();
  const hits = [];
  if (q) {
    for (const c of D.chapters) {
      for (const p of c.paragraphs) {
        const plain = p.text.replace(/\*\*/g, "");
        if (plain.includes(q))
          hits.push({ ch: c.idx, chTitle: c.title, paraId: p.id, snippet: plain });
      }
    }
  }
  return `<div class="find-bar" onclick="event.stopPropagation()">
    <div class="find-row">
      ${icon("search", 14)}
      <input id="find-q" type="text" placeholder="全书检索（按章节分组命中）…" value="${esc(S.findQuery)}" />
      <span class="tabnum" style="font-size:11.5px;color:var(--ink3);padding:0 4px">${hits.length ? `${hits.length} 处` : "0"}</span>
      <button class="icon-btn sm" type="button" data-act="close-find">${icon("x", 14)}</button>
    </div>
    ${
      hits.length
        ? `<div class="find-list">
      ${hits
        .map(
          h => `<button class="find-item ${S.flashParaId === h.paraId ? "on" : ""}" type="button" data-act="jump-cite" data-ch="${h.ch}" data-para="${h.paraId}">
        <span class="ch">${esc(h.chTitle)}</span>
        ${esc(h.snippet.slice(0, 56))}…
      </button>`
        )
        .join("")}
    </div>`
        : ""
    }
  </div>`;
}

function renderHudPopovers() {
  if (S.hudPop === "aa") {
    const p = S.prefs;
    return `<div class="hud-pop aa-pop" onclick="event.stopPropagation()">
      <div class="aa-row">
        <div class="aa-label"><span>阅读方式（无感切换）</span><span>${p.flow === "scrolled" ? "连续滚动" : p.spread ? "双栏对页" : "单页翻页"}</span></div>
        <div class="aa-seg">
          <button class="${p.flow === "paginated" && !p.spread ? "on" : ""}" type="button" data-act="set-flow" data-flow="single">单页翻页</button>
          <button class="${p.flow === "paginated" && p.spread ? "on" : ""}" type="button" data-act="set-flow" data-flow="spread">双栏对页</button>
          <button class="${p.flow === "scrolled" ? "on" : ""}" type="button" data-act="set-flow" data-flow="scrolled">连续滚动</button>
        </div>
      </div>
      <div class="aa-row">
        <div class="aa-label"><span>书页纸色（CSS 变量原生注入）</span></div>
        <div class="theme-dots">
          <button class="theme-opt ${p.theme === "paper" ? "on" : ""}" style="background:#fffdf9;color:#43392c" type="button" data-act="set-theme" data-theme="paper">暖纸</button>
          <button class="theme-opt ${p.theme === "white" ? "on" : ""}" style="background:#ffffff;color:#222" type="button" data-act="set-theme" data-theme="white">纯白</button>
          <button class="theme-opt ${p.theme === "green" ? "on" : ""}" style="background:#e8f0e4;color:#2c3a2b" type="button" data-act="set-theme" data-theme="green">护眼绿</button>
          <button class="theme-opt ${p.theme === "night" ? "on" : ""}" style="background:#1a1815;color:#ddd4c4" type="button" data-act="set-theme" data-theme="night">深夜墨</button>
        </div>
      </div>
      <div class="aa-row">
        <div class="aa-label"><span>字体</span></div>
        <div class="aa-seg">
          <button class="${p.font === "serif" ? "on" : ""}" type="button" data-act="set-font" data-font="serif">暖纸宋体</button>
          <button class="${p.font === "sans" ? "on" : ""}" type="button" data-act="set-font" data-font="sans">系统黑体</button>
          <button class="${p.font === "kai" ? "on" : ""}" type="button" data-act="set-font" data-font="kai">雅致楷体</button>
        </div>
      </div>
      <div class="aa-row">
        <div class="aa-label"><span>字号</span><span class="tabnum">${p.fontSize}px</span></div>
        <div class="aa-step">
          <button class="icon-btn sm" type="button" data-act="font-size" data-delta="-1">${icon("minus", 13)}</button>
          <input type="range" min="14" max="24" value="${p.fontSize}" data-range="fontSize" />
          <button class="icon-btn sm" type="button" data-act="font-size" data-delta="1">${icon("plus", 13)}</button>
        </div>
      </div>
      <div class="aa-row">
        <div class="aa-label"><span>行距 · 栏宽</span><span class="tabnum">${p.lineHeight.toFixed(1)}</span></div>
        <div class="aa-step">
          <input type="range" min="14" max="22" value="${Math.round(p.lineHeight * 10)}" data-range="lineHeight" />
          <div class="seg" style="margin-left:4px">
            ${[
              ["narrow", "窄"],
              ["medium", "中"],
              ["wide", "宽"],
            ]
              .map(
                ([k, l]) =>
                  `<button class="${p.width === k ? "on" : ""}" type="button" data-act="set-width" data-w="${k}">${l}</button>`
              )
              .join("")}
          </div>
        </div>
      </div>
    </div>`;
  }
  if (S.hudPop === "prog") {
    const ch = currentChapter();
    return `<div class="hud-pop prog-pop" onclick="event.stopPropagation()">
      <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px">
        <strong style="color:var(--ink1)">${esc(ch.title)}</strong>
        <span class="tabnum" style="color:var(--accent-text);font-weight:600">${Math.round(ch.prog * 100)}%</span>
      </div>
      <input type="range" min="0" max="4" value="${D.chapters.findIndex(c => c.idx === ch.idx)}" data-range="chapterPos" style="width:100%;accent-color:var(--accent)" />
      <div class="prog-ticks">${D.chapters.map(c => `<i class="${c.idx <= ch.idx ? "done" : ""}"></i>`).join("")}</div>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <button class="btn sm outline" type="button" data-act="prev-ch">${icon("left", 13)}上一章</button>
        <button class="btn sm accent-soft" type="button" data-act="jump-ch" data-ch="6">跳到末章（测自动已读）</button>
        <button class="btn sm outline" type="button" data-act="next-ch">下一章${icon("right", 13)}</button>
      </div>
    </div>`;
  }
  return "";
}

function renderHud() {
  const ch = currentChapter();
  const isSpread = S.prefs.flow === "paginated" && S.prefs.spread;
  const contBar = S.continuous
    ? `<div class="cont-bar">
    <span style="color:var(--accent-text);font-weight:650">连续划线中</span>
    ${Object.keys(COLOR_META)
      .map(
        c =>
          `<button class="fb-color" type="button" data-act="cont-color" data-color="${c}"><span class="swatch ${c} ${S.prefs.lastColor === c ? "active" : ""}"></span></button>`
      )
      .join("")}
    <span class="sep-v"></span>
    ${Object.entries(STYLE_META)
      .map(
        ([k, m]) =>
          `<button class="icon-btn sm ${S.prefs.lastStyle === k ? "on" : ""}" type="button" title="${m.label}" data-act="cont-style" data-style="${k}">${icon(m.icon, 13)}</button>`
      )
      .join("")}
    <button class="btn sm" style="height:22px;padding:0 7px;font-size:11.5px" type="button" data-act="toggle-cont">退出 Esc</button>
  </div>`
    : "";

  const jumpPill = S.jumpBack
    ? `<button class="jump-pill" type="button" title="返回跳转前位置 (⌘[)" data-act="jump-back">
    ${icon("backArrow", 13)}<span>返回 ${esc(S.jumpBack.label)}</span>
  </button>`
    : "";

  return `${renderHudPopovers()}
  <div class="hud-wrap" onclick="event.stopPropagation()">
    ${contBar}
    <div class="hud-row">
      ${jumpPill}
      <div class="hud">
        <button class="icon-btn sm" type="button" title="上一章" data-act="prev-ch">${icon("left", 15)}</button>
        <button class="hud-prog-btn" type="button" title="进度与章节跳转" data-act="toggle-hud-pop" data-pop="prog">
          <b>${Math.round(ch.prog * 100)}%</b><span>· ${esc(ch.title.split("·")[0].trim())}</span>${icon("down", 12)}
        </button>
        <button class="icon-btn sm" type="button" title="下一章" data-act="next-ch">${icon("right", 15)}</button>
        <span class="sep-v"></span>
        <button class="btn sm ${S.hudPop === "aa" ? "on" : ""}" style="font-weight:650;font-family:Georgia,serif" type="button" title="排版与阅读模式 (Aa)" data-act="toggle-hud-pop" data-pop="aa">Aa</button>
        <button class="icon-btn sm ${S.continuous ? "on" : ""}" type="button" title="连续划线模式 (A)" data-act="toggle-cont">${icon("hl", 15)}</button>
        <button class="icon-btn sm ${S.prefs.margin && !isSpread && !S.rightDock ? "on" : ""}" type="button" title="展开/收起页边批注 (M)" data-act="toggle-margin">${icon("panelRight", 15)}</button>
        <button class="icon-btn sm ${S.findOpen ? "on" : ""}" type="button" title="全书查找 (⌘F)" data-act="toggle-find">${icon("search", 15)}</button>
        <span class="sep-v"></span>
        <button class="icon-btn sm ${S.rightDock === "note" ? "on" : ""}" style="position:relative" type="button" title="关联文档（卡片 / 文章 / 项目文档）" data-act="open-dock" data-dock="note">${icon("pen", 15)}<span class="hud-badge">1</span></button>
        <button class="icon-btn sm" style="position:relative" type="button" title="关联白板" data-act="toast-board">${icon("board", 15)}</button>
        <span class="sep-v"></span>
        <button class="icon-btn sm ${S.rightDock === "chat" ? "on" : ""}" style="${S.rightDock === "chat" ? "" : "color:var(--accent-text)"}" type="button" title="打开对话 (Ctrl/⌘ J)" data-act="open-dock" data-dock="chat">${icon("msg", 15)}</button>
        <button class="icon-btn sm" type="button" title="导出…" data-act="open-export">${icon("download", 14)}</button>
      </div>
    </div>
  </div>`;
}

function renderReaderOverlays() {
  return `${renderFloatToolbar()}${renderNoteCard()}${renderQuickAiBubble()}${renderFootnoteCard()}${renderFindBar()}`;
}

function renderLightbox() {
  return `<div class="lightbox" data-act="close-dlg">
    <div class="lb-canvas" onclick="event.stopPropagation()">
      <svg viewBox="0 0 520 140" width="100%" style="display:block">
        <rect x="14" y="20" width="142" height="76" rx="10" fill="var(--well)" stroke="var(--line1)" stroke-width="1.5"/>
        <text x="85" y="52" text-anchor="middle" fill="var(--ink1)" font-size="14" font-weight="650">头脑中的知识</text>
        <text x="85" y="74" text-anchor="middle" fill="var(--ink3)" font-size="11.5">概念模型 · 模糊记忆</text>
        <rect x="190" y="20" width="140" height="76" rx="10" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.5"/>
        <text x="260" y="52" text-anchor="middle" fill="var(--accent-text)" font-size="14" font-weight="650">意符与外部约束</text>
        <text x="260" y="74" text-anchor="middle" fill="var(--ink2)" font-size="11.5">示能 · 映射 · 反馈</text>
        <rect x="364" y="20" width="142" height="76" rx="10" fill="var(--well)" stroke="var(--line1)" stroke-width="1.5"/>
        <text x="435" y="52" text-anchor="middle" fill="var(--ink1)" font-size="14" font-weight="650">精确行动</text>
        <text x="435" y="74" text-anchor="middle" fill="var(--ink3)" font-size="11.5">低负荷 · 零模式错误</text>
        <path d="M156 58 L188 58 M330 58 L362 58" stroke="var(--accent)" stroke-width="2"/>
        <polygon points="188,58 180,53 180,63" fill="var(--accent)"/>
        <polygon points="362,58 354,53 354,63" fill="var(--accent)"/>
        <text x="260" y="122" text-anchor="middle" fill="var(--ink2)" font-size="12">图 3-1 · 内部认知与外界线索的协同闭环（高清原图视图）</text>
      </svg>
    </div>
    <div class="lb-bar" onclick="event.stopPropagation()">
      <button class="btn sm" type="button" data-act="lb-copy">${icon("copy", 13)}复制图片</button>
      <button class="btn sm accent-soft" type="button" data-act="lb-excerpt">${icon("quote", 13)}摘入关联文档</button>
      <button class="btn sm primary" type="button" data-act="lb-ai">${icon("sparkles", 13)}问 AI · 解读图表</button>
      <button class="icon-btn sm" type="button" data-act="close-dlg">${icon("x", 15)}</button>
    </div>
  </div>`;
}

function renderExportDialog() {
  const md =
    `# 《${currentBook().title}》标注笔记\n\n` +
    D.annotations
      .map(
        a =>
          `### ${a.chapterTitle} (${Math.round(a.progress * 100)}%)\n> ${a.quote}\n${a.note ? `\n${a.note}\n` : ""}`
      )
      .join("\n");
  return `<div class="dlg-mask" data-act="close-dlg">
    <div class="dlg" onclick="event.stopPropagation()">
      <div class="dlg-head">
        <h2>导出标注笔记（按章节聚合 Markdown）</h2>
        <button class="icon-btn sm" type="button" data-act="close-dlg">${icon("x", 15)}</button>
      </div>
      <textarea readonly rows="10" style="width:100%;padding:10px;border-radius:9px;border:1px solid var(--line1);background:var(--well);font:12px/1.6 ui-monospace,Menlo,monospace">${esc(md)}</textarea>
      <div class="dlg-foot">
        <button class="btn" type="button" data-act="close-dlg">关闭</button>
        <button class="btn outline" type="button" data-act="export-copy">${icon("copy", 13)}复制 Markdown</button>
        <button class="btn primary" type="button" data-act="export-article">${icon("file", 13)}生成 Tau 文章</button>
      </div>
    </div>
  </div>`;
}

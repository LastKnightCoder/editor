/* 场景 3 · 创作模式起草文章（Compose 预摆白板） */

(function () {
  const { kindMeta, notes, mapInsights } = window.INSIGHT_DATA;
  const { initMockBar, initSidebar, showToast, getParam, escapeHtml } = window.MOCK_SHELL;

  const valid = ["m-gap", "m-pattern", "m-chain", "m-asked"];
  const paramMark = getParam("mark");

  const state = {
    markId: valid.includes(paramMark) ? paramMark : "m-gap",
    citedIds: new Set(),
    expandedIds: new Set(),
    completed: false,
  };

  initMockBar(
    "compose",
    `
      <span style="color:#a89a85;font-size:12px">数据演示:</span>
      <button class="mb-btn" data-cm="m-gap">主题缺口（4 篇）</button>
      <button class="mb-btn" data-cm="m-pattern">隐性模式（3 篇）</button>
    `
  );
  initSidebar("compose");

  const board = document.getElementById("board-canvas");
  const titleEl = document.getElementById("art-title");
  const editor = document.getElementById("art-editor");
  const statEl = document.getElementById("board-cited-stat");
  const statusEl = document.getElementById("compose-status");
  const finishBtn = document.getElementById("btn-finish-compose");
  const kindLabel = document.getElementById("art-kind-label");

  function currentMark() {
    return mapInsights.find(m => m.id === state.markId) || mapInsights[4];
  }

  function hasContent() {
    return editor.textContent.trim().length > 0;
  }

  function updateStatus() {
    const m = currentMark();
    statEl.textContent = `已引用 ${state.citedIds.size} / ${m.items.length}`;
    if (state.completed) {
      statusEl.style.color = "var(--ok)";
      statusEl.textContent = "✓ 洞见已闭环";
      finishBtn.disabled = true;
      finishBtn.textContent = "✓ 已闭环";
    } else if (hasContent()) {
      statusEl.style.color = "var(--ok)";
      statusEl.textContent = "正文已起草 · 可闭环";
      finishBtn.disabled = false;
      finishBtn.textContent = "完成起草并闭环";
    } else {
      statusEl.style.color = "var(--ink-3)";
      statusEl.textContent = "空草稿 · 写入后闭环洞见";
      finishBtn.disabled = true;
      finishBtn.textContent = "完成起草并闭环";
    }
  }

  function appendBlock(html) {
    const p = document.createElement("p");
    p.style.margin = "0 0 11px";
    p.innerHTML = html;
    editor.appendChild(p);
    editor.focus();
    updateStatus();
  }

  function citeNote(nid) {
    const n = notes[nid];
    if (!n) return;
    state.citedIds.add(nid);
    appendBlock(
      `结合 <span class="inline-cite" contenteditable="false">↗ ${escapeHtml(
        n.title
      )}</span> ：${escapeHtml(n.excerpt)}`
    );
    showToast(`已从白板引用《${n.title}》`);
    renderBoard();
  }

  function renderBoard() {
    const m = currentMark();
    const km = kindMeta[m.kind];
    const angles = m.angles || [
      "梳理背景与核心矛盾",
      "串联合并涉及笔记中的互补论据",
      "收束出可执行的个人原则",
    ];

    document.querySelectorAll("[data-cm]").forEach(btn => {
      btn.classList.toggle("on", btn.getAttribute("data-cm") === state.markId);
    });

    board.innerHTML = `
      <div class="board-brief">
        <div style="display:flex;align-items:center;gap:6px">
          <span class="kind-tag ${km.cls}">${km.label}</span>
          <span class="dock-sub">洞见背景便签</span>
          <span class="sp"></span>
          <button class="btn btn-sm btn-soft" id="btn-insert-angles">插入大纲</button>
        </div>
        <div class="flat-title">${escapeHtml(m.title)}</div>
        <p class="flat-body">${escapeHtml(m.reason)}</p>
        <ul class="angle-list">
          ${angles.map(a => `<li>${escapeHtml(a)}</li>`).join("")}
        </ul>
      </div>

      <div style="display:flex;align-items:center;gap:6px">
        <span class="sec-label">预摆素材 · ${m.items.length} 篇</span>
        <span class="sp"></span>
        <button class="btn btn-sm btn-ghost" id="btn-cite-all">全部引用</button>
      </div>

      <div class="board-grid">
        ${m.items
          .map(nid => {
            const n = notes[nid];
            const isCited = state.citedIds.has(nid);
            const isExp = state.expandedIds.has(nid);
            return `
              <article class="board-card ${isCited ? "cited" : ""}">
                <div style="display:flex;align-items:center;gap:6px">
                  <span style="font-size:12.5px;font-weight:600;color:var(--ink-1)">${escapeHtml(n.title)}</span>
                  <span class="sp"></span>
                  ${
                    isCited
                      ? `<span class="status-pill done">✓ 已引用</span>`
                      : `<span class="dock-sub">${escapeHtml(n.type)}</span>`
                  }
                </div>
                <p class="flat-excerpt">${escapeHtml(n.excerpt)}</p>
                ${
                  isExp
                    ? `<div class="board-card-full">${n.body
                        .map(p => `<p style="margin:0 0 6px">${escapeHtml(p)}</p>`)
                        .join("")}</div>`
                    : ""
                }
                <div class="flat-actions">
                  <button class="btn btn-sm btn-ghost" data-board-cite="${nid}" style="margin-left:-8px">
                    ${isCited ? "再次引用" : "+ 引用"}
                  </button>
                  <button class="btn btn-sm btn-ghost" data-board-exp="${nid}">
                    ${isExp ? "收起" : "展开"}
                  </button>
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    `;

    document.getElementById("btn-insert-angles").addEventListener("click", () => {
      angles.forEach(a => appendBlock(`<b>## ${escapeHtml(a)}</b>`));
      showToast("已将建议章节大纲插入右侧文章");
    });

    document.getElementById("btn-cite-all").addEventListener("click", () => {
      m.items.forEach(nid => state.citedIds.add(nid));
      const chips = m.items
        .map(
          nid =>
            `<span class="inline-cite" contenteditable="false">↗ ${escapeHtml(
              notes[nid].title
            )}</span>`
        )
        .join("、");
      appendBlock(`本文综合了以下笔记的核心观点：${chips}。`);
      showToast(`已一键引用全部 ${m.items.length} 篇素材`);
      renderBoard();
    });

    board
      .querySelectorAll("[data-board-cite]")
      .forEach(b => b.addEventListener("click", () => citeNote(b.getAttribute("data-board-cite"))));
    board.querySelectorAll("[data-board-exp]").forEach(b =>
      b.addEventListener("click", () => {
        const nid = b.getAttribute("data-board-exp");
        if (state.expandedIds.has(nid)) state.expandedIds.delete(nid);
        else state.expandedIds.add(nid);
        renderBoard();
      })
    );
  }

  function loadScenario(markId) {
    state.markId = markId;
    state.citedIds.clear();
    state.expandedIds.clear();
    state.completed = false;
    const m = currentMark();
    titleEl.value = m.suggestedTitle || m.title;
    kindLabel.textContent = `来自「${kindMeta[m.kind].label}」洞见`;
    editor.innerHTML = "";
    renderBoard();
    updateStatus();
  }

  document
    .querySelectorAll("[data-cm]")
    .forEach(b => b.addEventListener("click", () => loadScenario(b.getAttribute("data-cm"))));
  editor.addEventListener("input", updateStatus);
  finishBtn.addEventListener("click", () => {
    state.completed = true;
    updateStatus();
    showToast("文章已保存并闭环原洞见，图谱将记录本文链接", () => {
      state.completed = false;
      updateStatus();
    });
  });

  loadScenario(state.markId);
})();

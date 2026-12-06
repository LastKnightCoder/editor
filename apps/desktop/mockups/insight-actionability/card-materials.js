/* 场景 2 · 带着材料写卡片（左右对称平铺纸面） */

(function () {
  const { kindMeta, notes, mapInsights } = window.INSIGHT_DATA;
  const { initMockBar, initSidebar, showToast, getParam, escapeHtml } = window.MOCK_SHELL;

  const validIds = ["m-asked", "m-pattern", "m-chain"];
  const paramMark = getParam("mark");

  const state = {
    markId: validIds.includes(paramMark) ? paramMark : "m-asked",
    dockNoteId: null,
    citedIds: new Set(),
    showOutline: false,
    completed: false,
  };

  // 演示切换器放在窗口外 .mock-bar，不占用真实界面空间
  initMockBar(
    "card",
    `
      <span style="color:#a89a85;font-size:12px">数据演示:</span>
      <button class="mb-btn" data-sw="m-asked">聊过没沉淀</button>
      <button class="mb-btn" data-sw="m-pattern">隐性模式</button>
      <button class="mb-btn" data-sw="m-chain">推理链缺环</button>
    `
  );
  initSidebar("card");

  const titleInput = document.getElementById("card-title");
  const editor = document.getElementById("card-editor");
  const dock = document.getElementById("materials-dock");
  const statusText = document.getElementById("draft-status-text");
  const citeCounter = document.getElementById("cite-counter");
  const btnToCompose = document.getElementById("btn-to-compose");

  function currentMark() {
    return mapInsights.find(m => m.id === state.markId) || mapInsights[1];
  }

  function hasRealContent() {
    return editor.textContent.trim().length > 0;
  }

  function updateDraftStatus() {
    citeCounter.textContent = `已引用 ${state.citedIds.size} 篇`;
    if (state.completed) {
      statusText.style.color = "var(--ok)";
      statusText.textContent = "✓ 洞见已闭环";
    } else if (hasRealContent()) {
      statusText.style.color = "var(--ok)";
      statusText.textContent = "已有内容 · 可完成洞见";
    } else {
      statusText.style.color = "var(--ink-3)";
      statusText.textContent = "空草稿（离开不消耗洞见）";
    }
    const doneBtn = document.getElementById("btn-complete-insight");
    if (doneBtn) {
      doneBtn.disabled = !hasRealContent() || state.completed;
      doneBtn.textContent = state.completed ? "✓ 洞见已完成" : "标记洞见已完成";
    }
  }

  function syncMockSwitcher() {
    document.querySelectorAll("[data-sw]").forEach(b => {
      b.classList.toggle("on", b.getAttribute("data-sw") === state.markId);
    });
  }

  function loadScenario(markId) {
    state.markId = markId;
    state.dockNoteId = null;
    state.showOutline = false;
    state.completed = false;
    state.citedIds.clear();

    const m = currentMark();
    titleInput.value =
      m.suggestedTitle ||
      (m.kind === "asked" ? "为什么 AI 建议必须带上下文才能转化为行动" : m.title);
    editor.innerHTML = "";
    btnToCompose.href = `compose-handoff.html?mark=${encodeURIComponent(m.id)}`;
    syncMockSwitcher();
    updateDraftStatus();
    renderDock();
  }

  function appendToEditor(html) {
    const p = document.createElement("p");
    p.style.margin = "0 0 10px";
    p.innerHTML = html;
    editor.appendChild(p);
    editor.focus();
    updateDraftStatus();
  }

  function insertCitation(noteId) {
    const n = notes[noteId];
    if (!n) return;
    state.citedIds.add(noteId);
    appendToEditor(
      `参考 <span class="inline-cite" contenteditable="false" data-jump="${n.id}">↗ ${escapeHtml(
        n.title
      )}</span> ：${escapeHtml(n.excerpt)}`
    );
    showToast(`已插入引用《${n.title}》`);
    renderDock();
  }

  function getOutlineItems(m) {
    if (m.angles && m.angles.length) return m.angles;
    return [
      "核心现象：AI 建议看完有共鸣，却因为界面切换和上下文丢失卡在行动前一步",
      "两种承接方式：短思考用右栏「洞见材料」伴写，多笔记综合用创作模式白板起草",
      "补齐暂缓出口：加入收件箱待办并挂载涉及笔记，避免立刻做与永久忽略二选一",
    ];
  }

  function renderFullNoteInDock(noteId) {
    const n = notes[noteId];
    if (!n) return;
    dock.innerHTML = `
      <div class="dock-head">
        <button class="btn btn-sm btn-ghost" id="btn-back-materials" style="margin-left:-6px">← 洞见材料</button>
        <span class="sp"></span>
        <span class="dock-sub">${escapeHtml(n.type)} · 可编辑</span>
      </div>
      <div class="dock-paper">
        <input class="doc-title-input" value="${escapeHtml(n.title)}" />
        <div class="doc-editor" contenteditable="true">
          ${n.body.map(p => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join("")}
        </div>
      </div>
      <div class="dock-foot">
        <button class="btn btn-sm btn-soft" id="btn-cite-from-dock">插入该笔记引用</button>
        <span class="sp"></span>
        <span class="dock-sub">左侧草稿保持不动</span>
      </div>
    `;
    document.getElementById("btn-back-materials").addEventListener("click", () => {
      state.dockNoteId = null;
      renderDock();
    });
    document.getElementById("btn-cite-from-dock").addEventListener("click", () => {
      insertCitation(noteId);
    });
  }

  function renderDock() {
    if (state.dockNoteId) {
      renderFullNoteInDock(state.dockNoteId);
      return;
    }

    const m = currentMark();
    const km = kindMeta[m.kind];
    const outlineItems = getOutlineItems(m);

    dock.innerHTML = `
      <div class="dock-head">
        <span class="dock-title">洞见材料</span>
        <span class="sp"></span>
        <span class="kind-tag ${km.cls}">${km.label}</span>
      </div>

      <div class="dock-body">
        <div class="dock-sec">
          <div class="flat-title">${escapeHtml(m.title)}</div>
          <p class="flat-body">${escapeHtml(m.reason)}</p>
          <div class="flat-actions">
            <button class="btn btn-sm btn-soft" id="btn-gen-outline">
              ${state.showOutline ? "收起草稿提纲" : "✨ AI 生成草稿提纲"}
            </button>
          </div>
        </div>

        ${
          state.showOutline
            ? `
          <div class="outline-sec">
            <span class="sec-label" style="color:var(--accent-text)">AI 建议提纲（不覆盖已有正文）</span>
            <ol>
              ${outlineItems.map(it => `<li>${escapeHtml(it)}</li>`).join("")}
            </ol>
            <div class="flat-actions">
              <button class="btn btn-sm btn-soft" id="btn-insert-outline">插入正文</button>
              <button class="btn btn-sm btn-ghost" id="btn-close-outline">收起</button>
            </div>
          </div>
        `
            : ""
        }

        ${
          m.promptExchanges && m.promptExchanges.length
            ? `
          <div class="sec-header">原对话上下文 · ${m.promptExchanges.length} 轮</div>
          ${m.promptExchanges
            .map(
              ex => `
            <div class="flat-item static">
              <div class="qa-time">${escapeHtml(ex.time)}</div>
              <div class="qa-q">${escapeHtml(ex.question)}</div>
              <p class="qa-a">${escapeHtml(ex.answer)}</p>
              <div class="flat-actions">
                <button class="btn btn-sm btn-ghost" data-insert-qa="${ex.id}" style="margin-left:-8px">+ 插入观点到正文</button>
              </div>
            </div>
          `
            )
            .join("")}
        `
            : ""
        }

        <div class="sec-header">涉及笔记 · ${m.items.length} 篇</div>
        ${m.items
          .map(nid => {
            const n = notes[nid];
            const isCited = state.citedIds.has(nid);
            return `
              <div class="flat-item static ${isCited ? "cited" : ""}">
                <div style="display:flex;align-items:center;gap:6px">
                  <span style="font-size:13px;font-weight:600;color:var(--ink-1)">${escapeHtml(n.title)}</span>
                  <span class="sp"></span>
                  ${isCited ? `<span class="status-pill done">✓ 已引用</span>` : `<span class="dock-sub">${escapeHtml(n.type)}</span>`}
                </div>
                <p class="flat-excerpt">${escapeHtml(n.excerpt)}</p>
                <div class="flat-actions">
                  <button class="btn btn-sm btn-ghost" data-cite="${nid}" style="margin-left:-8px">${isCited ? "再次插入引用" : "+ 插入引用"}</button>
                  <button class="btn btn-sm btn-ghost" data-open-full="${nid}">打开全文 →</button>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>

      <div class="dock-foot">
        <button class="btn btn-primary" id="btn-complete-insight" ${!hasRealContent() || state.completed ? "disabled" : ""}>
          ${state.completed ? "✓ 洞见已完成" : "标记洞见已完成"}
        </button>
        <span class="sp"></span>
        <a class="btn btn-ghost btn-sm" href="index.html">返回图谱</a>
      </div>
    `;

    document.getElementById("btn-gen-outline").addEventListener("click", () => {
      state.showOutline = !state.showOutline;
      renderDock();
    });
    const closeOutline = document.getElementById("btn-close-outline");
    if (closeOutline) {
      closeOutline.addEventListener("click", () => {
        state.showOutline = false;
        renderDock();
      });
    }
    const insertOutline = document.getElementById("btn-insert-outline");
    if (insertOutline) {
      insertOutline.addEventListener("click", () => {
        outlineItems.forEach((line, idx) => {
          appendToEditor(`<b>${idx + 1}. </b>${escapeHtml(line)}`);
        });
        state.showOutline = false;
        showToast("已将提纲插入卡片正文");
        renderDock();
      });
    }
    dock.querySelectorAll("[data-insert-qa]").forEach(b => {
      b.addEventListener("click", () => {
        const ex = (m.promptExchanges || []).find(x => x.id === b.getAttribute("data-insert-qa"));
        if (!ex) return;
        appendToEditor(`> ${escapeHtml(ex.answer)}`);
        showToast("已将原对话要点插入正文");
      });
    });
    dock.querySelectorAll("[data-cite]").forEach(b => {
      b.addEventListener("click", () => insertCitation(b.getAttribute("data-cite")));
    });
    dock.querySelectorAll("[data-open-full]").forEach(b => {
      b.addEventListener("click", () => {
        state.dockNoteId = b.getAttribute("data-open-full");
        renderDock();
      });
    });
    const completeBtn = document.getElementById("btn-complete-insight");
    if (completeBtn) {
      completeBtn.addEventListener("click", () => {
        state.completed = true;
        updateDraftStatus();
        showToast("洞见已标记完成，并关联到当前卡片", () => {
          state.completed = false;
          updateDraftStatus();
        });
      });
    }
  }

  document
    .querySelectorAll("[data-sw]")
    .forEach(b => b.addEventListener("click", () => loadScenario(b.getAttribute("data-sw"))));
  editor.addEventListener("input", updateDraftStatus);
  editor.addEventListener("click", e => {
    const chip = e.target.closest("[data-jump]");
    if (chip) {
      state.dockNoteId = chip.getAttribute("data-jump");
      renderDock();
    }
  });

  loadScenario(state.markId);
})();

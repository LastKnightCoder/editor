/* 场景 1 · 知识图谱 AI 洞见交互逻辑（平铺纸面清单） */

(function () {
  const { kindMeta, topics, notes, mapInsights } = window.INSIGHT_DATA;
  const { initMockBar, initSidebar, showToast, bumpTodoCount, getParam, escapeHtml } =
    window.MOCK_SHELL;

  initMockBar("map");
  initSidebar("map");

  const insights = mapInsights.map(m => ({ ...m }));
  const state = {
    topicFilter: "all",
    statusTab: "open",
    selectedId: getParam("mark") || insights[0].id,
    dockNoteId: null,
    viewBox: { x: 0, y: 0, w: 840, h: 640 },
  };

  const svg = document.getElementById("map-svg");
  const dock = document.getElementById("right-dock");

  function getSelected() {
    return insights.find(m => m.id === state.selectedId) || null;
  }

  function filteredInsights() {
    return insights.filter(m => {
      if (state.statusTab === "open" && m.status !== "open") return false;
      if (state.statusTab === "deferred" && m.status !== "deferred") return false;
      if (state.statusTab === "done" && m.status !== "linked") return false;
      if (state.topicFilter !== "all" && m.topic !== state.topicFilter) return false;
      return true;
    });
  }

  function animateViewBox(target) {
    const start = { ...state.viewBox };
    const t0 = performance.now();
    const dur = 260;
    function step(now) {
      const p = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      state.viewBox = {
        x: start.x + (target.x - start.x) * e,
        y: start.y + (target.y - start.y) * e,
        w: start.w + (target.w - start.w) * e,
        h: start.h + (target.h - start.h) * e,
      };
      svg.setAttribute(
        "viewBox",
        `${state.viewBox.x.toFixed(1)} ${state.viewBox.y.toFixed(1)} ${state.viewBox.w.toFixed(1)} ${state.viewBox.h.toFixed(1)}`
      );
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function focusOnInsight(m) {
    if (!m) {
      animateViewBox({ x: 0, y: 0, w: 840, h: 640 });
      return;
    }
    const pts = m.items.map(id => notes[id]).filter(Boolean);
    if (m.kind === "asked") {
      const t = topics.find(x => x.id === m.topic);
      if (t) pts.push({ x: t.x + Math.cos(m.pinAngle) * t.r, y: t.y + Math.sin(m.pinAngle) * t.r });
    }
    if (!pts.length) return;
    let minX = Math.min(...pts.map(p => p.x)) - 135;
    let maxX = Math.max(...pts.map(p => p.x)) + 135;
    let minY = Math.min(...pts.map(p => p.y)) - 115;
    let maxY = Math.max(...pts.map(p => p.y)) + 115;
    let w = Math.max(400, Math.min(840, maxX - minX));
    let h = (w * 640) / 840;
    if (h < maxY - minY) {
      h = Math.min(640, maxY - minY);
      w = (h * 840) / 640;
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const x = Math.max(0, Math.min(840 - w, cx - w / 2));
    const y = Math.max(0, Math.min(640 - h, cy - h / 2));
    animateViewBox({ x, y, w, h });
  }

  function renderMap() {
    const sel = getSelected();
    const activeNoteIds = new Set(sel ? sel.items : []);
    const activeTopics = new Set(
      sel ? (sel.topic === "cross" ? sel.items.map(id => notes[id]?.topic) : [sel.topic]) : []
    );

    let html = "";
    topics.forEach(t => {
      const dim = sel && !activeTopics.has(t.id);
      const isFiltered = state.topicFilter === t.id;
      html += `
        <g class="island ${dim ? "dimmed" : ""} ${isFiltered ? "filtered" : ""}" data-topic="${t.id}">
          <circle class="island-bg" cx="${t.x}" cy="${t.y}" r="${t.r}" />
          <text class="island-title" x="${t.x}" y="${t.y - t.r - 10}" text-anchor="middle">${escapeHtml(t.name)}</text>
        </g>
      `;
    });

    insights.forEach(m => {
      if (m.status === "dismissed") return;
      const isSel = sel && sel.id === m.id;
      const dim = sel && !isSel;
      const color = m.status === "linked" ? "#61795f" : kindMeta[m.kind].color;

      if (m.kind === "bridge" && m.items.length >= 2) {
        const a = notes[m.items[0]];
        const b = notes[m.items[1]];
        const mx = (a.x + b.x) / 2;
        const my = Math.min(a.y, b.y) - 64;
        const dash = m.status === "linked" ? "" : 'stroke-dasharray="6 5"';
        html += `
          <g class="${dim ? "dimmed" : ""}" style="cursor:pointer" data-mark="${m.id}">
            <path d="M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}" fill="none" stroke="${color}" stroke-width="${isSel ? 3 : 2}" ${dash} />
            <circle cx="${mx}" cy="${my + 32}" r="10" fill="${color}" />
            <text x="${mx}" y="${my + 36}" text-anchor="middle" fill="#fff" font-size="10" font-weight="700">${m.status === "linked" ? "✓" : "⇄"}</text>
          </g>
        `;
      } else if (m.kind === "asked") {
        const t = topics.find(x => x.id === m.topic);
        if (t) {
          const px = t.x + Math.cos(m.pinAngle) * t.r;
          const py = t.y + Math.sin(m.pinAngle) * t.r;
          html += `
            <g class="${dim ? "dimmed" : ""}" style="cursor:pointer" data-mark="${m.id}">
              <circle cx="${px}" cy="${py}" r="${isSel ? 13 : 10}" fill="${color}" stroke="var(--surface)" stroke-width="2" />
              <text x="${px}" y="${py + 4}" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">?</text>
            </g>
          `;
        }
      } else if (m.items.length >= 2 && isSel) {
        for (let i = 0; i < m.items.length - 1; i++) {
          const a = notes[m.items[i]];
          const b = notes[m.items[i + 1]];
          html += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="2" stroke-dasharray="4 4" opacity="0.8" />`;
        }
      }
    });

    Object.values(notes).forEach(n => {
      const isActive = activeNoteIds.has(n.id);
      const dim = sel && !isActive;
      html += `
        <g class="node-g ${isActive ? "active" : ""} ${dim ? "dimmed" : ""}" data-note="${n.id}">
          ${isActive ? `<circle cx="${n.x}" cy="${n.y}" r="13" fill="var(--accent-soft)" />` : ""}
          <circle class="node-dot" cx="${n.x}" cy="${n.y}" r="${isActive ? 7.5 : 5.5}" />
          <text class="node-label" x="${n.x}" y="${n.y + 19}" text-anchor="middle">${escapeHtml(
            n.title.length > 11 ? n.title.slice(0, 11) + "…" : n.title
          )}</text>
        </g>
      `;
    });

    svg.innerHTML = html;

    svg.querySelectorAll("[data-topic]").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        const tid = el.getAttribute("data-topic");
        state.topicFilter = state.topicFilter === tid ? "all" : tid;
        state.dockNoteId = null;
        renderAll();
      });
    });
    svg.querySelectorAll("[data-mark]").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        state.selectedId = el.getAttribute("data-mark");
        state.dockNoteId = null;
        const m = getSelected();
        if (m) focusOnInsight(m);
        renderAll();
      });
    });
    svg.querySelectorAll("[data-note]").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        state.dockNoteId = el.getAttribute("data-note");
        renderDock();
      });
    });
  }

  function primaryLabel(m) {
    if (m.kind === "bridge") return "建立文档级关联";
    if (m.kind === "asked") return "带着对话写卡片";
    if (m.kind === "gap") return "在创作模式起草文章";
    return "带着材料写卡片";
  }

  function runPrimary(m) {
    if (m.kind === "bridge") {
      m.status = "linked";
      const [a, b] = m.items.map(id => notes[id].title);
      showToast(`已建立双向关联：〈${a}〉↔〈${b}〉`, () => {
        m.status = "open";
        state.statusTab = "open";
        state.selectedId = m.id;
        renderAll();
      });
      renderAll();
      return;
    }
    if (m.kind === "gap") {
      window.location.href = `compose-handoff.html?mark=${encodeURIComponent(m.id)}`;
      return;
    }
    window.location.href = `card-materials.html?mark=${encodeURIComponent(m.id)}`;
  }

  function renderNoteDock(noteId) {
    const n = notes[noteId];
    if (!n) return;
    dock.innerHTML = `
      <div class="dock-head">
        <button class="btn btn-sm btn-ghost" id="dock-back" style="margin-left:-6px">← 洞见清单</button>
        <span class="sp"></span>
        <span class="dock-sub">${escapeHtml(n.type)} · 可编辑</span>
      </div>
      <div class="dock-paper">
        <input class="doc-title-input" value="${escapeHtml(n.title)}" />
        <div class="doc-editor" contenteditable="true">
          ${n.body.map(p => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join("")}
        </div>
      </div>
    `;
    document.getElementById("dock-back").addEventListener("click", () => {
      state.dockNoteId = null;
      renderDock();
    });
  }

  function renderDock() {
    if (state.dockNoteId) {
      renderNoteDock(state.dockNoteId);
      return;
    }
    const openCnt = insights.filter(m => m.status === "open").length;
    const defCnt = insights.filter(m => m.status === "deferred").length;
    const doneCnt = insights.filter(m => m.status === "linked").length;
    document.getElementById("tb-open-count").textContent = `${openCnt} 条待处理`;

    const list = filteredInsights();

    dock.innerHTML = `
      <div class="dock-head">
        <span class="dock-title">图谱洞见</span>
        <span class="sp"></span>
        <div class="tab-row">
          <button class="tab-btn ${state.statusTab === "open" ? "on" : ""}" data-st="open">待处理 ${openCnt}</button>
          <button class="tab-btn ${state.statusTab === "deferred" ? "on" : ""}" data-st="deferred">暂缓 ${defCnt}</button>
          <button class="tab-btn ${state.statusTab === "done" ? "on" : ""}" data-st="done">已完成 ${doneCnt}</button>
        </div>
      </div>

      <div class="filter-bar">
        <div class="chip-row">
          <button class="chip ${state.topicFilter === "all" ? "on" : ""}" data-tf="all">全部</button>
          <button class="chip ${state.topicFilter === "cross" ? "on" : ""}" data-tf="cross">跨主题</button>
          ${topics
            .map(
              t =>
                `<button class="chip ${state.topicFilter === t.id ? "on" : ""}" data-tf="${t.id}">${escapeHtml(t.name)}</button>`
            )
            .join("")}
        </div>
      </div>

      <div class="dock-body">
        ${
          list.length === 0
            ? `<div class="dock-sub" style="padding:28px 16px;text-align:center">当前筛选下没有洞见条目。</div>`
            : list
                .map(m => {
                  const km = kindMeta[m.kind];
                  const isSel = m.id === state.selectedId;
                  return `
                    <div class="flat-item ${isSel ? "selected" : ""}" data-row="${m.id}">
                      <div style="display:flex;align-items:center;gap:6px">
                        <span class="kind-tag ${km.cls}">${km.label}</span>
                        ${m.status === "linked" ? `<span class="status-pill done">✓ 已完成</span>` : ""}
                        ${m.status === "deferred" ? `<span class="status-pill deferred">已入待办</span>` : ""}
                      </div>
                      <div class="flat-title">${escapeHtml(m.title)}</div>
                      <p class="flat-body">${escapeHtml(m.reason)}</p>
                      <div class="chip-row">
                        ${m.items
                          .map(nid => {
                            const n = notes[nid];
                            return `<button class="note-chip" data-open-note="${nid}" title="在右栏打开全文"><span class="dot"></span>${escapeHtml(n.title)}</button>`;
                          })
                          .join("")}
                      </div>
                      ${
                        isSel && m.status === "open"
                          ? `
                        <div class="flat-actions">
                          <button class="btn btn-sm btn-primary" data-act="primary" data-id="${m.id}">${primaryLabel(m)}</button>
                          ${
                            m.kind !== "bridge" && m.kind !== "gap"
                              ? `<button class="btn btn-sm" data-act="compose" data-id="${m.id}">创作模式起草</button>`
                              : ""
                          }
                          ${
                            m.kind === "gap"
                              ? `<button class="btn btn-sm" data-act="card" data-id="${m.id}">带着材料写卡片</button>`
                              : ""
                          }
                          <button class="btn btn-sm btn-ghost" data-act="todo" data-id="${m.id}">加入待办</button>
                          <button class="btn btn-sm btn-ghost" data-act="dismiss" data-id="${m.id}">忽略</button>
                        </div>
                      `
                          : isSel && m.status === "linked"
                            ? `
                        <div class="flat-actions">
                          <span class="dock-sub">已建立双向文档关联</span>
                          <span class="sp"></span>
                          <button class="btn btn-sm btn-ghost" data-act="reopen" data-id="${m.id}">撤销</button>
                        </div>
                      `
                            : isSel && m.status === "deferred"
                              ? `
                        <div class="flat-actions">
                          <span class="dock-sub">已加入收件箱待办</span>
                          <span class="sp"></span>
                          <button class="btn btn-sm btn-ghost" data-act="reopen" data-id="${m.id}">移回待处理</button>
                        </div>
                      `
                              : ""
                      }
                    </div>
                  `;
                })
                .join("")
        }
      </div>
    `;

    dock.querySelectorAll("[data-tf]").forEach(b =>
      b.addEventListener("click", () => {
        state.topicFilter = b.getAttribute("data-tf");
        renderAll();
      })
    );
    dock.querySelectorAll("[data-st]").forEach(b =>
      b.addEventListener("click", () => {
        state.statusTab = b.getAttribute("data-st");
        const first = filteredInsights()[0];
        if (first) state.selectedId = first.id;
        renderAll();
      })
    );
    dock.querySelectorAll("[data-row]").forEach(row => {
      row.addEventListener("click", () => {
        state.selectedId = row.getAttribute("data-row");
        const m = getSelected();
        if (m) focusOnInsight(m);
        renderAll();
      });
    });
    dock.querySelectorAll("[data-open-note]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        state.dockNoteId = btn.getAttribute("data-open-note");
        renderDock();
      });
    });
    dock.querySelectorAll("[data-act]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const act = btn.getAttribute("data-act");
        const m = insights.find(x => x.id === btn.getAttribute("data-id"));
        if (!m) return;
        if (act === "primary") runPrimary(m);
        else if (act === "compose") {
          window.location.href = `compose-handoff.html?mark=${encodeURIComponent(m.id)}`;
        } else if (act === "card") {
          window.location.href = `card-materials.html?mark=${encodeURIComponent(m.id)}`;
        } else if (act === "todo") {
          m.status = "deferred";
          bumpTodoCount(1);
          showToast(`已加入收件箱待办，并挂载 ${m.items.length} 篇涉及笔记`, () => {
            m.status = "open";
            bumpTodoCount(-1);
            renderAll();
          });
          renderAll();
        } else if (act === "dismiss") {
          m.status = "dismissed";
          showToast("已忽略该条洞见", () => {
            m.status = "open";
            renderAll();
          });
          renderAll();
        } else if (act === "reopen") {
          if (m.status === "deferred") bumpTodoCount(-1);
          m.status = "open";
          state.statusTab = "open";
          renderAll();
        }
      });
    });
  }

  function renderAll() {
    renderMap();
    renderDock();
  }

  document.getElementById("btn-reset-view").addEventListener("click", () => {
    state.selectedId = null;
    animateViewBox({ x: 0, y: 0, w: 840, h: 640 });
    renderAll();
  });
  document.getElementById("btn-fit-all").addEventListener("click", () => {
    animateViewBox({ x: 0, y: 0, w: 840, h: 640 });
  });
  document.getElementById("btn-focus-sel").addEventListener("click", () => {
    const sel = getSelected();
    if (sel) focusOnInsight(sel);
  });

  renderAll();
  const initSel = getSelected();
  if (initSel) focusOnInsight(initSel);
})();

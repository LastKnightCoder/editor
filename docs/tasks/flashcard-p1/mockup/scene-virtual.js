// Scene 5: 大卡库虚拟列表（真实 2,400 条摘要滑动窗口）+ 今日已搁置横幅 + 单卡详情/参考正文按需加载
window.P1SceneVirtual = (() => {
  const ROW_H = 44;
  const OVERSCAN = 4;

  function filteredVirtual(state) {
    const q = state.vSearch.trim().toLowerCase();
    return state.virtualCards.filter(c => {
      if (state.vFilter === "leech" && c.lapses < state.leechThreshold) return false;
      if (state.vFilter === "due" && (c.dueDays > 0 || c.status === "suspended" || c.buried))
        return false;
      if (state.vFilter === "buried" && !c.buried) return false;
      if (q && !c.prompt.toLowerCase().includes(q) && !c.tag.toLowerCase().includes(q))
        return false;
      return true;
    });
  }

  function render(state, api) {
    const list = filteredVirtual(state);
    const buriedCount = state.virtualCards.filter(c => c.buried).length;
    const leechCount = state.virtualCards.filter(c => c.lapses >= state.leechThreshold).length;
    const selected = list.find(c => c.id === state.vSelectedId) || list[0] || null;

    return api.desktopShell({
      badge: 2400,
      topSub: "列表走轻量摘要投影（不预拉参考正文）· @tanstack/react-virtual 保持恒定 DOM 节点",
      topActions: `<span class="chip ok tnum" id="domStatChip">列表总计 ${list.length.toLocaleString()} 张 · 实际渲染约 18 行</span>`,
      pills: "",
      body: `
        <div class="perf-bar">
          <input class="input" id="vSearchInput" value="${state.vSearch}" placeholder="在 2,400 张卡片中即时搜索…" style="width:230px" />
          <div class="seg">
            <button type="button" class="${state.vFilter === "all" ? "on" : ""}" data-vf="all">全部 (${state.virtualCards.length})</button>
            <button type="button" class="${state.vFilter === "due" ? "on" : ""}" data-vf="due">待复习</button>
            <button type="button" class="${state.vFilter === "leech" ? "on" : ""}" data-vf="leech">易忘 (${leechCount})</button>
            <button type="button" class="${state.vFilter === "buried" ? "on" : ""}" data-vf="buried">已搁置 (${buriedCount})</button>
          </div>
          <span style="margin-left:auto;font-size:11.5px;color:var(--tau-ink-3)" class="mono">init payload: ~180 KB（原全量 ~6.4 MB）</span>
        </div>
        ${
          buriedCount > 0
            ? `
          <div class="buried-banner">
            <span>今日已搁置 ${buriedCount} 张卡片（明日 04:00 自动恢复）</span>
            <button type="button" class="btn sm secondary" id="unburyAllBtn">立即取消搁置</button>
          </div>
        `
            : ""
        }
        <div class="vlist-split">
          <div class="vlist-viewport" id="vViewport">
            <div id="vSpacer" style="position:relative;height:${list.length * ROW_H}px"></div>
          </div>
          <aside class="detail-pane" id="vDetailPane">
            ${renderDetailPane(selected, state)}
          </aside>
        </div>
      `,
    });
  }

  function renderDetailPane(card, state) {
    if (!card)
      return `<div style="color:var(--tau-ink-3);padding:32px 0;text-align:center">无匹配卡片</div>`;
    const hydrated = Boolean(state.vHydrated[card.id]);
    return `
      <div style="display:flex;align-items:center;justify-content:space-between">
        <span class="chip">${window.P1Data.TYPE_LABELS[card.type]}</span>
        <span class="chip ${hydrated ? "ok" : "info"}">${hydrated ? "详情已按需缓存" : "摘要态 · 按需拉取中"}</span>
      </div>
      <div style="font-size:13.5px;font-weight:600;line-height:1.6">${card.prompt}</div>
      <div style="font-size:12px;color:var(--tau-ink-2)" class="tnum">
        标签 #${card.tag} · 稳定度 ${card.stability ?? "新卡"}${card.stability ? " 天" : ""} · 遗忘 ${card.lapses} 次
      </div>
      <div style="padding:12px;border-radius:10px;background:var(--tau-bg-page);display:flex;flex-direction:column;gap:8px">
        <div style="font-size:11.5px;font-weight:600;color:var(--tau-ink-2)">完整富文本与参考资料（按需 IPC 加载）</div>
        ${
          hydrated
            ? `
          <div style="font-size:12.5px;line-height:1.65;color:var(--tau-ink-1)">
            已通过 <code class="mono">flashcard:get-by-id(${card.id})</code> 单卡加载完整 Slate JSON 答案与解析${card.refCount ? "，以及 1 篇关联笔记正文" : ""}。
          </div>
        `
            : `
          <div class="skel" style="width:92%"></div>
          <div class="skel" style="width:76%"></div>
          <div class="skel" style="width:60%"></div>
        `
        }
      </div>
      <div style="display:flex;gap:8px;margin-top:auto">
        <button type="button" class="btn sm secondary" id="vToggleBury" style="flex:1;justify-content:center">
          ${card.buried ? "取消搁置" : "搁置到明天"}
        </button>
        <button type="button" class="btn sm soft" id="vReschedule" style="flex:1;justify-content:center">手动改期</button>
      </div>
    `;
  }

  function bind(root, state, api) {
    const list = filteredVirtual(state);
    const viewport = root.querySelector("#vViewport");
    const spacer = root.querySelector("#vSpacer");
    const chip = root.querySelector("#domStatChip");

    const paintWindow = () => {
      if (!viewport || !spacer) return;
      const top = viewport.scrollTop;
      const vh = viewport.clientHeight || 420;
      const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
      const end = Math.min(list.length, Math.ceil((top + vh) / ROW_H) + OVERSCAN);
      let html = "";
      for (let i = start; i < end; i++) {
        const c = list[i];
        const dueLabel = c.buried
          ? `<span style="color:var(--tau-info)">今日搁置</span>`
          : c.status === "suspended"
            ? `<span style="color:var(--tau-ink-3)">已暂停</span>`
            : c.dueDays === 0
              ? `<span style="color:var(--tau-accent-text);font-weight:600">今天到期</span>`
              : `<span style="color:var(--tau-ink-3)">${c.dueDays} 天后</span>`;
        html += `
          <div class="vlist-row ${c.id === state.vSelectedId ? "sel" : ""}" style="top:${i * ROW_H}px" data-vrow="${c.id}">
            <span class="chip">${window.P1Data.TYPE_LABELS[c.type]}</span>
            <span class="trunc">${c.prompt}</span>
            <span class="trunc" style="color:var(--tau-ink-3);font-size:11.5px">#${c.tag}</span>
            <span class="tnum" style="font-size:11.5px;color:${c.lapses >= state.leechThreshold ? "var(--tau-danger);font-weight:600" : "var(--tau-ink-3)"}">${c.lapses >= state.leechThreshold ? `⚠ 忘 ${c.lapses}` : c.stability ? `${c.stability}d` : "新卡"}</span>
            <span style="text-align:right;font-size:11.5px" class="tnum">${dueLabel}</span>
          </div>
        `;
      }
      spacer.innerHTML = html;
      if (chip) {
        chip.textContent = `总计 ${list.length.toLocaleString()} 张 · 实渲染 ${end - start} 个 DOM 节点`;
      }
      spacer.querySelectorAll("[data-vrow]").forEach(row => {
        row.addEventListener("click", () => {
          const id = Number(row.dataset.vrow);
          state.vSelectedId = id;
          if (!state.vHydrated[id]) {
            paintWindow();
            const pane = root.querySelector("#vDetailPane");
            const picked = list.find(x => x.id === id);
            if (pane) pane.innerHTML = renderDetailPane(picked, state);
            window.setTimeout(() => {
              state.vHydrated[id] = true;
              if (state.scene === "virtual" && state.vSelectedId === id) api.render();
            }, 260);
          } else {
            api.render();
          }
        });
      });
    };

    if (viewport) {
      viewport.scrollTop = state.vScrollTop || 0;
      paintWindow();
      viewport.addEventListener("scroll", () => {
        state.vScrollTop = viewport.scrollTop;
        paintWindow();
      });
    }

    const searchInput = root.querySelector("#vSearchInput");
    searchInput?.addEventListener("input", e => {
      state.vSearch = e.target.value;
      state.vScrollTop = 0;
      api.render();
      const again = document.querySelector("#vSearchInput");
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
    });
    root.querySelectorAll("[data-vf]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.vFilter = btn.dataset.vf;
        state.vScrollTop = 0;
        api.render();
      });
    });
    root.querySelector("#unburyAllBtn")?.addEventListener("click", () => {
      state.virtualCards.forEach(c => {
        c.buried = false;
      });
      api.toast("已取消今日全部搁置，卡片恢复进入今日队列");
      api.render();
    });
    root.querySelector("#vToggleBury")?.addEventListener("click", () => {
      const target = list.find(c => c.id === state.vSelectedId) || list[0];
      if (!target) return;
      target.buried = !target.buried;
      api.toast(target.buried ? "已搁置至明日 04:00" : "已取消搁置");
      api.render();
    });
    root.querySelector("#vReschedule")?.addEventListener("click", () => {
      const target = list.find(c => c.id === state.vSelectedId) || list[0];
      if (!target) return;
      api.openRescheduleModal(target.id, true);
    });
  }

  return { render, bind };
})();

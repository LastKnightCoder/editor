// Scene 1: 层级卡组（总览树形折叠、父组聚合复习、子组面包屑钻取、新建/移动上级卡组弹窗）
window.P1SceneHierarchy = (() => {
  function getChildren(decks, parentId) {
    return decks.filter(d => d.parentId === parentId);
  }

  function getSubtreeIds(decks, deckId) {
    const out = [deckId];
    for (const child of getChildren(decks, deckId)) {
      out.push(...getSubtreeIds(decks, child.id));
    }
    return out;
  }

  function aggregateDeck(decks, deckId) {
    const ids = new Set(getSubtreeIds(decks, deckId));
    let dueNew = 0,
      dueLearn = 0,
      dueRev = 0,
      total = 0;
    const spark = [0, 0, 0, 0, 0, 0, 0];
    for (const d of decks) {
      if (!ids.has(d.id)) continue;
      dueNew += d.ownNew;
      dueLearn += d.ownLearning;
      dueRev += d.ownReview;
      total += d.totalOwn;
      d.spark.forEach((v, i) => {
        spark[i] += v;
      });
    }
    return {
      due: dueNew + dueLearn + dueRev,
      dueNew,
      dueLearn,
      dueRev,
      total,
      spark,
      hasChildren: getChildren(decks, deckId).length > 0,
    };
  }

  function getBreadcrumb(decks, deckId) {
    const chain = [];
    let cur = decks.find(d => d.id === deckId);
    while (cur) {
      chain.unshift(cur);
      cur = cur.parentId ? decks.find(d => d.id === cur.parentId) : null;
    }
    return chain;
  }

  function renderSpark(values) {
    const max = Math.max(1, ...values);
    return `<div class="spark" title="未来 7 天到期">${values
      .map(
        (v, idx) =>
          `<i class="${idx === 0 ? "hi" : ""}" style="height:${Math.max(12, Math.round((v / max) * 100))}%"></i>`
      )
      .join("")}</div>`;
  }

  function renderMix(agg) {
    const t = Math.max(1, agg.total);
    const wNew = Math.round((agg.dueNew / t) * 100);
    const wLearn = Math.round((agg.dueLearn / t) * 100);
    const wRev = Math.max(8, 100 - wNew - wLearn);
    return `<div class="mix-bar">
      <i style="width:${wNew}%;background:var(--tau-info)"></i>
      <i style="width:${wLearn}%;background:var(--tau-warn)"></i>
      <i style="width:${wRev}%;background:var(--tau-ok)"></i>
    </div>`;
  }

  function renderTreeRows(state, parentId, depth) {
    const rows = [];
    for (const deck of getChildren(state.decks, parentId)) {
      const agg = aggregateDeck(state.decks, deck.id);
      const collapsed = Boolean(state.collapsedDecks[deck.id]);
      const depthClass = depth === 1 ? "child-1" : depth >= 2 ? "child-2" : "";
      rows.push(`
        <div class="tree-row ${depthClass} ${agg.hasChildren ? "is-parent" : ""}" data-open-deck="${deck.id}">
          <div class="tree-name-cell">
            ${
              agg.hasChildren
                ? `<button type="button" class="caret-btn" data-toggle-deck="${deck.id}" aria-label="展开或折叠">${collapsed ? "▸" : "▾"}</button>`
                : `<span class="caret-spacer"></span>`
            }
            <span class="deck-mark" style="background:${deck.color}22;color:${deck.color}">${deck.emoji}</span>
            <div class="trunc">
              <div class="tree-title trunc">${deck.name} ${deck.scheduleOverride ? `<span class="chip accent" style="height:18px;font-size:10px;margin-left:4px">独立计划 ${Math.round((deck.desiredRetention || 0.9) * 100)}%</span>` : ""}</div>
              <div class="tree-meta">${agg.hasChildren ? `含子组共 ${agg.total} 张` : `${agg.total} 张卡片`}</div>
            </div>
          </div>
          <div class="tnum" style="font-size:12px">
            <span style="color:var(--tau-ink-1);font-weight:600">${agg.due} 张待学</span>
            <span style="color:var(--tau-ink-3)"> · 新 ${agg.dueNew}</span>
          </div>
          <div>${renderMix(agg)}</div>
          <div>${renderSpark(agg.spark)}</div>
          <div style="display:flex;justify-content:flex-end;gap:4px">
            <button type="button" class="btn sm ghost" data-add-sub="${deck.id}" title="新建子卡组">＋</button>
            <button type="button" class="btn sm soft" data-review-subtree="${deck.id}" title="${agg.hasChildren ? "合并复习本组及子卡组" : "复习本组"}">▶</button>
          </div>
        </div>
      `);
      if (agg.hasChildren && !collapsed) {
        rows.push(...renderTreeRows(state, deck.id, depth + 1));
      }
    }
    return rows;
  }

  function render(state, api) {
    const roots = getChildren(state.decks, null);
    const activeDeck = state.activeDeckId
      ? state.decks.find(d => d.id === state.activeDeckId)
      : null;
    const totalDue = roots.reduce((s, d) => s + aggregateDeck(state.decks, d.id).due, 0);
    const activeRootId = activeDeck ? getBreadcrumb(state.decks, activeDeck.id)[0]?.id : null;

    let bodyHtml = "";
    if (!activeDeck) {
      bodyHtml = `
        <div class="overview-hero">
          <div>
            <div class="hero-count tnum">今日计划 ${totalDue} 张</div>
            <div class="hero-sub">父卡组自动聚合子卡组额度 · 支持一键合并复习整个学科</div>
          </div>
          <div class="hero-actions">
            <button type="button" class="btn secondary" data-goto-custom>自定义学习</button>
            <button type="button" class="btn primary" data-review-all>开始复习</button>
          </div>
        </div>
        <div class="tree-wrap">
          <div class="tree-head">
            <span>卡组层级</span><span>今日额度</span><span>掌握构成</span><span>7 日到期</span><span style="text-align:right">操作</span>
          </div>
          ${renderTreeRows(state, null, 0).join("")}
        </div>
      `;
    } else {
      const crumb = getBreadcrumb(state.decks, activeDeck.id);
      const children = getChildren(state.decks, activeDeck.id);
      const agg = aggregateDeck(state.decks, activeDeck.id);
      const subIds = new Set(getSubtreeIds(state.decks, activeDeck.id));
      const scopeIds = state.subtreeFilter === "own" ? new Set([activeDeck.id]) : subIds;
      const deckCards = state.cards.filter(c => scopeIds.has(c.deckId));
      bodyHtml = `
        <div class="crumb-bar">
          <button type="button" data-select-deck="">今日总览</button>
          ${crumb.map((d, i) => `<span>/</span><button type="button" data-select-deck="${d.id}" style="${i === crumb.length - 1 ? "color:var(--tau-ink-1);font-weight:600" : ""}">${d.emoji} ${d.name}</button>`).join("")}
        </div>
        <div class="overview-hero" style="padding-top:8px">
          <span class="deck-mark" style="width:36px;height:36px;font-size:19px;background:${activeDeck.color}22;color:${activeDeck.color}">${activeDeck.emoji}</span>
          <div>
            <div class="hero-count" style="font-size:18px">${activeDeck.name}</div>
            <div class="hero-sub tnum">${agg.hasChildren ? `本组 + ${children.length} 个子卡组 · ` : ""}共 ${agg.total} 张 · 今日待复习 ${agg.due} 张</div>
          </div>
          <div class="hero-actions">
            <button type="button" class="btn secondary" data-add-sub="${activeDeck.id}">＋ 新建子卡组</button>
            <button type="button" class="btn secondary" data-goto-custom="${activeDeck.id}">自定义学习</button>
            <button type="button" class="btn primary" data-review-subtree="${activeDeck.id}">复习 ${agg.due} 张</button>
          </div>
        </div>
        ${
          children.length
            ? `
          <div class="subdeck-chips">
            <button type="button" class="pill ${state.subtreeFilter === "all" ? "on" : ""}" data-subtree-filter="all">全部子组 <span class="cnt">${agg.total}</span></button>
            <button type="button" class="pill ${state.subtreeFilter === "own" ? "on" : ""}" data-subtree-filter="own">仅本组 <span class="cnt">${activeDeck.totalOwn}</span></button>
            ${children
              .map(ch => {
                const ca = aggregateDeck(state.decks, ch.id);
                return `<button type="button" class="pill" data-select-deck="${ch.id}">${ch.emoji} ${ch.name} <span class="cnt">${ca.due}</span></button>`;
              })
              .join("")}
          </div>
        `
            : ""
        }
        <div style="padding:4px 22px 20px;display:flex;flex-direction:column;gap:6px">
          ${
            deckCards.length
              ? deckCards
                  .map(c => {
                    const owner = state.decks.find(d => d.id === c.deckId);
                    return `<div class="leech-row" style="justify-content:space-between">
              <div style="min-width:0;flex:1">
                <div class="trunc" style="font-weight:500">${c.prompt}</div>
                <div style="font-size:11.5px;color:var(--tau-ink-3);margin-top:2px">
                  ${owner ? `${owner.emoji} ${owner.name}` : ""} · ${window.P1Data.TYPE_LABELS[c.type]} · 稳定度 ${c.stability ?? "新卡"}${c.stability ? "天" : ""}
                  ${c.lapses >= state.leechThreshold ? ` · <span style="color:var(--tau-warn);font-weight:600">遗忘 ${c.lapses} 次（易忘）</span>` : ""}
                </div>
              </div>
              <button type="button" class="btn sm secondary" data-reschedule-card="${c.id}">改期</button>
            </div>`;
                  })
                  .join("")
              : `<div style="padding:36px;text-align:center;color:var(--tau-ink-3)">当前筛选范围下暂无示例卡片，点击上方子卡组芯片可继续钻取</div>`
          }
        </div>
      `;
    }

    return api.desktopShell({
      badge: totalDue,
      topSub: "顶栏只放顶层卡组 · 树形展开与面包屑留在纸面内",
      topActions: `
        <button type="button" class="btn secondary sm" data-open-deck-modal="">＋ 新建卡组</button>
        <button type="button" class="btn secondary sm" data-goto-analytics>概况与诊断</button>
      `,
      pills: `
        <button type="button" class="pill ${!activeDeck ? "on" : ""}" data-select-deck="">今日总览 <span class="cnt tnum">${totalDue}</span></button>
        ${roots
          .map(r => {
            const agg = aggregateDeck(state.decks, r.id);
            return `<button type="button" class="pill ${activeRootId === r.id ? "on" : ""}" data-select-deck="${r.id}">${r.emoji} ${r.name} <span class="cnt tnum">${agg.due}</span></button>`;
          })
          .join("")}
      `,
      body: bodyHtml,
    });
  }

  function bind(root, state, api) {
    root.querySelectorAll("[data-toggle-deck]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const id = Number(btn.dataset.toggleDeck);
        state.collapsedDecks[id] = !state.collapsedDecks[id];
        api.render();
      });
    });
    root.querySelectorAll("[data-open-deck]").forEach(row => {
      row.addEventListener("click", () => {
        state.activeDeckId = Number(row.dataset.openDeck);
        state.subtreeFilter = "all";
        api.render();
      });
    });
    root.querySelectorAll("[data-select-deck]").forEach(btn => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.selectDeck;
        state.activeDeckId = val ? Number(val) : null;
        state.subtreeFilter = "all";
        api.render();
      });
    });
    root.querySelectorAll("[data-subtree-filter]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.subtreeFilter = btn.dataset.subtreeFilter;
        api.render();
      });
    });
    root.querySelectorAll("[data-add-sub], [data-open-deck-modal]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const parentId = btn.dataset.addSub ? Number(btn.dataset.addSub) : null;
        openDeckDialog(parentId, state, api);
      });
    });
    root.querySelectorAll("[data-review-subtree], [data-review-all]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const id = btn.dataset.reviewSubtree ? Number(btn.dataset.reviewSubtree) : null;
        const name = id ? state.decks.find(d => d.id === id)?.name : "全部卡组";
        state.sessionMode = "scheduled";
        state.sessionTitle = name || "全部卡组";
        api.toast(`已开始「${state.sessionTitle}」子树复习（含所有子卡组）`);
        api.setScene("session");
      });
    });
    root.querySelectorAll("[data-goto-custom]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (btn.dataset.gotoCustom) state.customFilter.deckId = Number(btn.dataset.gotoCustom);
        api.setScene("custom");
      });
    });
    root.querySelectorAll("[data-goto-analytics]").forEach(btn => {
      btn.addEventListener("click", () => api.setScene("analytics"));
    });
    root.querySelectorAll("[data-reschedule-card]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        api.openRescheduleModal(Number(btn.dataset.rescheduleCard));
      });
    });
  }

  function openDeckDialog(defaultParentId, state, api) {
    const options = state.decks
      .filter(d => getBreadcrumb(state.decks, d.id).length < 3)
      .map(d => {
        const path = getBreadcrumb(state.decks, d.id)
          .map(x => x.name)
          .join(" / ");
        return `<option value="${d.id}" ${d.id === defaultParentId ? "selected" : ""}>${path}</option>`;
      })
      .join("");
    api.openModal(
      `
      <div class="modal-head">
        <h2>${defaultParentId ? "新建子卡组" : "新建卡组"}</h2>
        <button type="button" class="btn sm ghost" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="field-row">
          <div class="field-label">卡组名称</div>
          <input class="input" id="newDeckName" placeholder="例如：文件系统与 IO" value="" />
        </div>
        <div class="field-row">
          <div class="field-label">上级卡组</div>
          <div>
            <select class="select" id="newDeckParent" style="width:100%">
              <option value="">无（顶层卡组）</option>
              ${options}
            </select>
            <div style="font-size:11px;color:var(--tau-ink-3);margin-top:4px">最多 3 层嵌套，父卡组可一键合并复习所有子卡组</div>
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn secondary" data-close-modal>取消</button>
        <button type="button" class="btn primary" id="confirmNewDeck">创建卡组</button>
      </div>
    `,
      modal => {
        modal.querySelector("#confirmNewDeck").addEventListener("click", () => {
          const name = modal.querySelector("#newDeckName").value.trim();
          if (!name) return;
          const parentVal = modal.querySelector("#newDeckParent").value;
          const parentId = parentVal ? Number(parentVal) : null;
          const nextId = Math.max(...state.decks.map(d => d.id)) + 1;
          state.decks.push({
            id: nextId,
            parentId,
            name,
            emoji: "📘",
            color: "#5c7d99",
            ownNew: 3,
            ownLearning: 0,
            ownReview: 0,
            totalOwn: 3,
            spark: [3, 0, 1, 0, 2, 0, 1],
            scheduleOverride: false,
          });
          if (parentId) state.collapsedDecks[parentId] = false;
          api.closeModal();
          api.toast(`已创建卡组「${name}」`);
          api.render();
        });
      }
    );
  }

  return { render, bind, getSubtreeIds, aggregateDeck, getBreadcrumb };
})();

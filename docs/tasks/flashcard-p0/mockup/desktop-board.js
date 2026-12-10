window.FC = window.FC || {};

(function (FC) {
  const TYPE_LABEL = {
    qa: "问答",
    cloze: "填空",
    "single-choice": "单选",
    "multiple-choice": "多选",
    boolean: "判断",
  };
  const STATUS_META = {
    new: { label: "新卡", cls: "bg-info" },
    learning: { label: "学习中", cls: "bg-warn" },
    review: { label: "巩固", cls: "bg-ok" },
    suspended: { label: "已暂停", cls: "bg-muted" },
  };
  const DIFF_LABEL = { foundation: "基础", standard: "常规", advanced: "进阶" };

  FC.TYPE_LABEL = TYPE_LABEL;
  FC.STATUS_META = STATUS_META;
  FC.DIFF_LABEL = DIFF_LABEL;

  FC.esc = function (str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };

  FC.getEffectiveSchedule = function (state, deckId) {
    const base = state.schedule;
    if (!deckId) return base;
    const deck = state.decks.find(d => d.id === deckId);
    if (!deck || !deck.override) return base;
    return { ...base, ...deck.override };
  };

  FC.computeTodayBudget = function (state, deckId) {
    const cards = state.cards.filter(
      c => c.status !== "suspended" && (!deckId || c.deckId === deckId)
    );
    const dueOld = cards.filter(c => c.status !== "new" && c.due === "now");
    const newReady = cards.filter(c => c.status === "new");
    const cfg = FC.getEffectiveSchedule(state, deckId);
    const decks = deckId ? state.decks.filter(d => d.id === deckId) : state.decks;
    const extraPool = decks.reduce((s, d) => s + (d.extraNewPool || 0), 0);
    const totalNewPool = newReady.length + extraPool;
    const dailyCap = cfg.dailyNew + (deckId ? 0 : state.extraNewAdded);
    const todayNew = Math.min(totalNewPool, dailyCap);
    const todayReview = Math.min(dueOld.length, cfg.dailyReview);
    const remainingPool = Math.max(0, totalNewPool - todayNew);
    const minutes = Math.max(1, Math.round((todayReview * 20 + todayNew * 40) / 60));
    return {
      todayReview,
      todayNew,
      totalToday: todayReview + todayNew,
      dailyCap,
      remainingPool,
      minutes,
      cfg,
    };
  };

  FC.renderSidebar = function (state, slim) {
    const budget = FC.computeTodayBudget(state, null);
    const items = [
      { id: "home", icon: "☀️", label: "今日" },
      { id: "cards", icon: "🗂️", label: "卡片" },
      { id: "articles", icon: "📄", label: "文章" },
      { id: "notebook", icon: "📚", label: "Notebook" },
      { id: "flashcards", icon: "🧠", label: "闪卡复习", active: true, count: budget.totalToday },
      { id: "todos", icon: "✓", label: "待办与日程" },
    ];
    return `
      <aside class="sidebar ${slim ? "slim" : ""}">
        <div class="win-dots"><span class="win-dot"></span><span class="win-dot"></span><span class="win-dot"></span></div>
        <div class="nav-group">工作区</div>
        ${items
          .map(
            it => `
          <div class="nav-item ${it.active ? "active" : ""}" title="${it.label}">
            <span>${it.icon}</span>
            <span class="nav-label">${it.label}</span>
            ${it.count ? `<span class="nav-count">${it.count}</span>` : ""}
          </div>
        `
          )
          .join("")}
      </aside>
    `;
  };

  function renderHeatmap(state) {
    const heat = state.heat;
    const cols = [];
    for (let i = 0; i < heat.length; i += 7) cols.push(heat.slice(i, i + 7));
    const sel = heat[state.heatSelected] || heat[heat.length - 1];
    const heatVar = n =>
      n <= 0
        ? "var(--heat-0)"
        : n < 5
          ? "var(--heat-1)"
          : n < 15
            ? "var(--heat-2)"
            : n < 26
              ? "var(--heat-3)"
              : "var(--heat-4)";
    return `
      <div class="stat-block">
        <h4><span>复习热力图（近半年）</span><span class="tnum" style="color:var(--tau-accent-text)">连续 14 天 · 最长 29 天</span></h4>
        <div class="heat-grid">
          ${cols
            .map(
              col => `
            <div class="heat-col">
              ${col
                .map(
                  d => `
                <button type="button" class="heat-cell ${d.idx === sel.idx ? "sel" : ""}"
                  style="background:${heatVar(d.count)}"
                  title="${d.label}：${d.count} 次复习"
                  data-act="pick-heat" data-idx="${d.idx}"></button>
              `
                )
                .join("")}
            </div>
          `
            )
            .join("")}
        </div>
        <div class="heat-detail">
          <span><b>${sel.label}</b> · 共 ${sel.count} 次评分</span>
          <span class="tnum">记住 ${sel.good} · 忘记 ${sel.again}</span>
        </div>
      </div>
    `;
  }

  function renderStatsDrawer(state) {
    const deck = state.activeDeckId ? state.decks.find(d => d.id === state.activeDeckId) : null;
    const forecast = deck ? deck.forecast : [21, 18, 17, 17, 18, 13, 15];
    const maxF = Math.max(1, ...forecast);
    return `
      <aside class="side-drawer">
        <div class="drawer-head">
          <div>
            <h3>${deck ? "卡组概况 · " + FC.esc(deck.name) : "复习概况"}</h3>
            <p>${deck ? "构成、热力图与未来 7 天到期" : "半年热力图、近 7 天评分与到期负荷"}</p>
          </div>
          <button type="button" class="icon-btn sm" data-act="toggle-stats" title="关闭">✕</button>
        </div>
        <div class="drawer-body">
          ${renderHeatmap(state)}
          <div class="stat-block">
            <h4><span>近 7 天评分</span><span class="tnum">142 次</span></h4>
            <div style="font-size:12.5px;color:var(--tau-ink-2);margin-bottom:8px">
              <b class="tnum" style="font-size:18px;color:var(--tau-ink-1);margin-right:5px">88%</b>记住（记得 + 轻松）
            </div>
            <div class="mix-bar" style="height:8px">
              <i class="bg-danger" style="width:7%"></i>
              <i class="bg-warn" style="width:5%"></i>
              <i class="bg-ok" style="width:68%"></i>
              <i class="bg-info" style="width:20%"></i>
            </div>
            <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px;margin-top:8px;font-size:11px;color:var(--tau-ink-2)" class="tnum">
              <span>忘记 10</span><span>模糊 7</span><span>记得 97</span><span>轻松 28</span>
            </div>
          </div>
          <div class="stat-block">
            <h4><span>未来 7 天到期</span><span class="tnum">含已开启 Fuzz 均衡</span></h4>
            <div style="display:flex;align-items:flex-end;gap:8px;height:78px;padding-top:10px">
              ${forecast
                .map(
                  (v, i) => `
                <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px">
                  <span style="font-size:10.5px;color:var(--tau-ink-3)" class="tnum">${v}</span>
                  <div style="width:100%;border-radius:5px 5px 2px 2px;height:${Math.max(6, Math.round((v / maxF) * 48))}px;background:${i === 0 ? "var(--tau-accent)" : "var(--tau-accent-soft)"}"></div>
                  <span style="font-size:10.5px;color:${i === 0 ? "var(--tau-accent-text)" : "var(--tau-ink-3)"}">${i === 0 ? "今天" : "+" + i + "天"}</span>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        </div>
      </aside>
    `;
  }

  function renderOverview(state) {
    const budget = FC.computeTodayBudget(state, null);
    const totalCards = state.cards.length + state.decks.reduce((s, d) => s + d.extraNewPool, 0);
    return `
      <div class="today-hero">
        <div style="flex:1;min-width:0">
          <div class="today-title tnum">今日计划复习 ${budget.totalToday} 张</div>
          <div class="today-sub tnum">
            <span>到期旧卡 <b style="color:var(--tau-ink-1)">${budget.todayReview}</b></span>
            <span class="sep">·</span>
            <span>今日新卡 <b style="color:var(--tau-info)">${budget.todayNew}</b> / ${budget.dailyCap} 上限</span>
            <span class="sep">·</span>
            <span>约 ${budget.minutes} 分钟</span>
            <span class="sep">·</span>
            <span>学习日 ${state.schedule.dayCutoff} 刷新</span>
          </div>
          <div class="today-pool">
            <span>卡库另有 <b class="tnum">${budget.remainingPool}</b> 张新卡按每日限额自动排入后续几天（共 ${totalCards} 张）</span>
            ${budget.remainingPool > 0 ? `<button type="button" class="link-act" data-act="bump-new">+ 临时追加 10 张</button>` : ""}
          </div>
        </div>
        <button type="button" class="btn primary" data-act="start-review" data-deck="">▶ 开始复习</button>
      </div>

      <section>
        <div class="sec-head">
          <h3>卡组</h3>
          <span class="sec-meta tnum">${state.decks.length} 个卡组 · ${totalCards} 张卡片</span>
          <span class="sec-right">按今日待复习排序</span>
        </div>
        <div class="ov-cols ov-th">
          <span></span><span>名称</span><span>今日可学（受限额保护）</span><span>新 / 学 / 固</span><span>7 日到期</span><span></span>
        </div>
        ${state.decks
          .map(deck => {
            const b = FC.computeTodayBudget(state, deck.id);
            const dc = state.cards.filter(c => c.deckId === deck.id);
            const nCount = dc.filter(c => c.status === "new").length + deck.extraNewPool;
            const lCount = dc.filter(c => c.status === "learning").length;
            const rCount = dc.filter(c => c.status === "review").length;
            const sum = Math.max(1, nCount + lCount + rCount);
            const maxF = Math.max(1, ...deck.forecast);
            return `
            <div class="ov-cols ov-row" data-act="open-deck" data-deck="${deck.id}">
              <span class="deck-mark ${deck.tone}">${deck.emoji}</span>
              <div style="min-width:0">
                <div class="trunc" style="font-size:13.5px;font-weight:550;display:flex;align-items:center;gap:6px">
                  <span class="trunc">${FC.esc(deck.name)}</span>
                  ${deck.override ? `<span class="tag-mini mono">R ${deck.override.retention}</span>` : ""}
                </div>
                <div class="trunc" style="font-size:11.5px;color:var(--tau-ink-3)">${FC.esc(deck.desc)}</div>
              </div>
              <div class="tnum" style="font-size:12px;color:var(--tau-ink-2);white-space:nowrap">
                <b style="color:var(--tau-ink-1)">${b.todayReview}</b> 旧 ·
                <b style="color:var(--tau-info)">${b.todayNew}</b> 新
                ${b.remainingPool > 0 ? `<span style="color:var(--tau-ink-3);font-size:11px">（余 ${b.remainingPool}）</span>` : ""}
              </div>
              <div class="mix-bar">
                <i class="bg-info" style="width:${(nCount / sum) * 100}%"></i>
                <i class="bg-warn" style="width:${(lCount / sum) * 100}%"></i>
                <i class="bg-ok" style="width:${(rCount / sum) * 100}%"></i>
              </div>
              <div class="fcast-mini">
                ${deck.forecast.map((v, i) => `<i class="${i === 0 ? "today" : ""}" style="height:${Math.max(15, Math.round((v / maxF) * 100))}%"></i>`).join("")}
              </div>
              <button type="button" class="icon-btn accent-round" title="复习该卡组" data-act="start-review" data-deck="${deck.id}" data-stop="1">▶</button>
            </div>
          `;
          })
          .join("")}
      </section>
    `;
  }

  function renderDeckBoard(state, deck) {
    const f = state.deckFilter;
    const allDeckCards = state.cards.filter(c => c.deckId === deck.id);
    const allTags = [...new Set(allDeckCards.flatMap(c => c.tags))];
    const b = FC.computeTodayBudget(state, deck.id);

    let list = allDeckCards.filter(c => {
      if (f.status === "due") {
        if (c.status === "suspended" || c.due !== "now") return false;
      } else if (f.status !== "all" && c.status !== f.status) return false;
      if (f.type !== "all" && c.type !== f.type) return false;
      if (f.tag !== "all" && !c.tags.includes(f.tag)) return false;
      if (f.difficulty !== "all" && c.difficulty !== f.difficulty) return false;
      if (f.search.trim()) {
        const kw = f.search.trim().toLowerCase();
        const hay = (c.promptText + " " + c.tags.join(" ")).toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    list = [...list].sort((a, bCard) => {
      if (f.sort === "stability") return (a.stability ?? -1) - (bCard.stability ?? -1);
      if (f.sort === "lapses") return (bCard.lapses || 0) - (a.lapses || 0);
      const rank = c => (c.status === "suspended" ? 3 : c.due === "now" ? 0 : 1);
      return rank(a) - rank(bCard);
    });

    const counts = {
      all: allDeckCards.length,
      due: allDeckCards.filter(c => c.status !== "suspended" && c.due === "now").length,
      new: allDeckCards.filter(c => c.status === "new").length,
      learning: allDeckCards.filter(c => c.status === "learning").length,
      review: allDeckCards.filter(c => c.status === "review").length,
      suspended: allDeckCards.filter(c => c.status === "suspended").length,
    };
    const selCount = state.selectedIds.size;
    const allVisibleSel = list.length > 0 && list.every(c => state.selectedIds.has(c.id));

    return `
      <div class="deck-head">
        <span class="deck-mark lg ${deck.tone}">${deck.emoji}</span>
        <div style="flex:1;min-width:0">
          <h3>${FC.esc(deck.name)}</h3>
          <p class="trunc">${FC.esc(deck.desc)}</p>
        </div>
        <button type="button" class="deck-quota tnum" data-act="open-schedule" data-deck="${deck.id}" title="调整此卡组调度覆写">
          ⚙ 日新 ${b.cfg.dailyNew} · R ${b.cfg.retention}${deck.override ? "（独立）" : "（继承全局）"}
        </button>
        <button type="button" class="btn primary" data-act="start-review" data-deck="${deck.id}">▶ 复习 ${b.totalToday} 张</button>
      </div>

      <div class="filter-bar">
        <div class="segmented" role="tablist">
          ${[
            ["all", "全部"],
            ["due", "待复习"],
            ["new", "新卡"],
            ["learning", "学习中"],
            ["review", "巩固"],
            ["suspended", "已暂停"],
          ]
            .map(
              ([k, lbl]) => `
            <button type="button" class="${f.status === k ? "on" : ""}" data-act="set-filter" data-key="status" data-val="${k}">
              ${lbl}<span class="seg-n">${counts[k]}</span>
            </button>
          `
            )
            .join("")}
        </div>
        <div class="search-box">
          <span style="color:var(--tau-ink-3)">⌕</span>
          <input type="text" placeholder="搜索题干或标签…" value="${FC.esc(f.search)}" data-input="deck-search" />
          ${f.search ? `<button type="button" style="color:var(--tau-ink-3)" data-act="set-filter" data-key="search" data-val="">✕</button>` : ""}
        </div>
        <select class="select" style="width:auto;height:30px;padding:0 8px" data-select="tag">
          <option value="all" ${f.tag === "all" ? "selected" : ""}>全部标签</option>
          ${allTags.map(t => `<option value="${FC.esc(t)}" ${f.tag === t ? "selected" : ""}>#${FC.esc(t)}</option>`).join("")}
        </select>
        <select class="select" style="width:auto;height:30px;padding:0 8px" data-select="difficulty">
          <option value="all" ${f.difficulty === "all" ? "selected" : ""}>全部难度</option>
          <option value="foundation" ${f.difficulty === "foundation" ? "selected" : ""}>基础</option>
          <option value="standard" ${f.difficulty === "standard" ? "selected" : ""}>常规</option>
          <option value="advanced" ${f.difficulty === "advanced" ? "selected" : ""}>进阶</option>
        </select>
        <select class="select" style="width:auto;height:30px;padding:0 8px" data-select="sort">
          <option value="due" ${f.sort === "due" ? "selected" : ""}>按到期排序</option>
          <option value="stability" ${f.sort === "stability" ? "selected" : ""}>按稳定性升序</option>
          <option value="lapses" ${f.sort === "lapses" ? "selected" : ""}>按遗忘次数降序</option>
        </select>
        <button type="button" class="btn sm ${state.batchMode ? "soft" : "secondary"}" data-act="toggle-batch">
          ${state.batchMode ? "完成多选" : "☑ 多选"}
        </button>
      </div>

      ${
        f.tag !== "all" || f.difficulty !== "all" || f.search
          ? `
        <div class="active-chips">
          ${f.tag !== "all" ? `<span class="chip">标签：#${FC.esc(f.tag)} <button type="button" data-act="set-filter" data-key="tag" data-val="all">×</button></span>` : ""}
          ${f.difficulty !== "all" ? `<span class="chip">难度：${DIFF_LABEL[f.difficulty]} <button type="button" data-act="set-filter" data-key="difficulty" data-val="all">×</button></span>` : ""}
          ${f.search ? `<span class="chip">关键词：“${FC.esc(f.search)}” <button type="button" data-act="set-filter" data-key="search" data-val="">×</button></span>` : ""}
        </div>
      `
          : ""
      }

      ${
        state.batchMode
          ? `
        <div class="batch-bar">
          <span class="batch-count tnum">已选 ${selCount} 张</span>
          <button type="button" class="btn sm ghost" data-act="batch-select-all">${allVisibleSel ? "取消全选" : "全选当前 " + list.length + " 张"}</button>
          <button type="button" class="btn sm secondary" data-act="open-batch-move" ${selCount ? "" : "disabled"}>移动卡组</button>
          <button type="button" class="btn sm secondary" data-act="batch-suspend" ${selCount ? "" : "disabled"}>暂停 / 恢复</button>
          <button type="button" class="btn sm secondary" data-act="open-batch-tag" ${selCount ? "" : "disabled"}>标签…</button>
          <button type="button" class="btn sm secondary" data-act="batch-diff" ${selCount ? "" : "disabled"}>设为进阶</button>
          <button type="button" class="btn sm danger-soft" data-act="batch-delete" ${selCount ? "" : "disabled"}>删除</button>
          <span style="margin-left:auto;font-size:11.5px;color:var(--tau-ink-3)">支持点击行勾选 · <span class="kbd">Esc</span> 退出</span>
        </div>
      `
          : ""
      }

      ${
        list.length === 0
          ? `
        <div style="padding:48px 0;text-align:center;color:var(--tau-ink-3)">没有符合当前筛选条件的闪卡</div>
      `
          : `
        <div style="display:flex;flex-direction:column;gap:2px">
          ${list
            .map(c => {
              const isSel = state.selectedIds.has(c.id);
              const sm = STATUS_META[c.status];
              return `
              <div class="card-row ${isSel ? "sel" : ""} ${c.status === "suspended" ? "muted" : ""}"
                   data-act="${state.batchMode ? "toggle-card-sel" : "open-editor"}" data-id="${c.id}">
                <span class="chk ${isSel ? "on" : ""}" data-act="toggle-card-sel" data-id="${c.id}" data-stop="1">✓</span>
                <span class="type-chip">${TYPE_LABEL[c.type]}</span>
                <span class="trunc" style="font-size:13px;font-weight:500">${FC.esc(c.promptText)}</span>
                <span class="trunc">${c.tags.map(t => `<span class="tag-mini">#${FC.esc(t)}</span>`).join("")}</span>
                <span style="font-size:11.5px;color:var(--tau-ink-3)" class="tnum">${DIFF_LABEL[c.difficulty]}${c.lapses >= 2 ? " · 忘" + c.lapses : ""}</span>
                <span class="status-dot"><i class="${sm.cls}"></i>${sm.label}</span>
                <span class="tnum" style="font-size:11.5px;text-align:right;color:${c.due === "now" && c.status !== "suspended" ? "var(--tau-accent-text)" : "var(--tau-ink-3)"}">${FC.esc(c.dueLabel)}</span>
              </div>
            `;
            })
            .join("")}
        </div>
      `
      }
    `;
  }

  FC.renderDesktopMain = function (state) {
    const budget = FC.computeTodayBudget(state, null);
    const activeDeck = state.activeDeckId
      ? state.decks.find(d => d.id === state.activeDeckId)
      : null;
    const totalCards = state.cards.length + state.decks.reduce((s, d) => s + d.extraNewPool, 0);
    return `
      <div class="win">
        ${FC.renderSidebar(state, false)}
        <div class="paper">
          <div class="paper-head">
            <div class="head-row">
              <h2>闪卡复习</h2>
              <span class="head-meta trunc tnum">今日计划 ${budget.totalToday} 张 · 共 ${totalCards} 张 · ${state.decks.length} 个卡组</span>
              <button type="button" class="btn sm ${state.statsOpen ? "soft" : "ghost"}" data-act="toggle-stats">📊 概况</button>
              <button type="button" class="btn sm ghost" data-act="open-schedule" data-deck="${activeDeck ? activeDeck.id : ""}">⚙ 调度设置</button>
              <button type="button" class="btn sm soft" data-act="open-editor" data-id="">＋ 新建闪卡</button>
            </div>
            <div class="deck-pills">
              <button type="button" class="deck-pill ${activeDeck === null ? "on" : ""}" data-act="open-deck" data-deck="">
                今日总览 <span class="pill-cnt">${budget.totalToday}</span>
              </button>
              ${state.decks
                .map(d => {
                  const db = FC.computeTodayBudget(state, d.id);
                  return `
                  <button type="button" class="deck-pill ${activeDeck && activeDeck.id === d.id ? "on" : ""}" data-act="open-deck" data-deck="${d.id}">
                    <span class="deck-mark sm ${d.tone}">${d.emoji}</span>
                    ${FC.esc(d.name)}
                    <span class="pill-cnt">${db.totalToday}</span>
                  </button>
                `;
                })
                .join("")}
            </div>
          </div>
          <div class="paper-body">
            <div class="scroll-pane">
              ${activeDeck ? renderDeckBoard(state, activeDeck) : renderOverview(state)}
            </div>
            ${state.statsOpen ? renderStatsDrawer(state) : ""}
          </div>
        </div>
      </div>
    `;
  };
})(window.FC);

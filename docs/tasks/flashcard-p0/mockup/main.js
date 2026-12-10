window.FC = window.FC || {};

(function (FC) {
  let state = FC.createInitialState();

  const BANNERS = {
    overview: {
      text: "<b>场景 1 · 今日总览与每日限额</b>：新卡受每日预算保护不再瞬间压垮队列，支持「临时追加 10 张」；点击右上角「概况」可展开带半年热力图的非模态抽屉。",
      try: "试试：点「+ 临时追加 10 张」或「📊 概况」",
    },
    schedule: {
      text: "<b>场景 2 · 调度与 FSRS-6 设置</b>：支持全局默认与单卡组覆写；拖动期望保留率滑块实时查看间隔与负荷变化，配置学习步与日切点。",
      try: "试试：拖动保留率滑块 / 切换卡组覆写并保存",
    },
    relearn: {
      text: "<b>场景 3 · 同轮学习步重考</b>：点「忘记 (1)」后卡片不会等 5 小时，而是按学习步重新插回本轮稍后位置并计入顶栏「学」计数，刷过 2 张后会带重考标记再次出现。",
      try: "试试：Space 翻面 → 点「忘记 (1)」观察队列与 ⌘Z 撤销",
    },
    rich: {
      text: "<b>场景 4 · 富文本填空与答案</b>：填空题完整保留公式、代码块与列表；支持「打字作答 / 点击揭晓」一键切换与宽松判分，翻面答案与解析同样为富文本。",
      try: "试试：点「试填容错样例」或切「点击揭晓」",
    },
    editor: {
      text: "<b>场景 5 · 双栏富文本制卡</b>：参考答案、选项与解析升级为带迷你工具条的富文本编辑器，右侧展示 FSRS 稳定性/难度与「重置记忆进度」。",
      try: "试试：点答案栏「∑ 公式块 / 代码块」按钮",
    },
    deck: {
      text: "<b>场景 6 · 桌面筛选与批量管理</b>：卡组页补齐搜索、标签、难度与排序；开启「多选」后在筛选行下方原位展开批量条，支持移动、暂停/恢复、三态标签与 5 秒撤销删除。",
      try: "试试：勾选几张卡 → 点「标签…」体验三态勾选",
    },
    mobile: {
      text: "<b>场景 7 · 移动端双屏对齐</b>：左屏补齐复习撤销（Undo）、⋯ 单卡菜单、Notebook 出处并将右滑修正为「记得 Good」；右屏补齐「已暂停」筛选与单卡暂停/恢复。",
      try: "试试：左屏翻面评分再点 ↶ 撤销；右屏切「已暂停」",
    },
  };

  function toast(msg, opts) {
    const root = document.getElementById("toastRoot");
    const el = document.createElement("div");
    el.className = "toast " + (opts && opts.tone ? opts.tone : "");
    el.innerHTML = `<span class="toast-dot"></span><span>${FC.esc(msg)}</span>${opts && opts.action ? `<button type="button" class="toast-act">${FC.esc(opts.action)}</button>` : ""}`;
    if (opts && opts.action && opts.onAction) {
      el.querySelector(".toast-act").addEventListener("click", () => {
        opts.onAction();
        el.remove();
      });
    }
    root.appendChild(el);
    setTimeout(() => el.remove(), opts && opts.action ? 5000 : 2800);
  }

  function openScheduleModal(deckId) {
    const scope = deckId ? String(deckId) : "global";
    const deck = deckId ? state.decks.find(d => d.id === Number(deckId)) : null;
    const base = { ...state.schedule, ...(deck && deck.override ? deck.override : {}) };
    state.modal = {
      kind: "schedule",
      scope,
      overrideOn: Boolean(deck && deck.override),
      draft: base,
    };
  }

  function openEditorModal(cardId) {
    const card = cardId ? state.cards.find(c => c.id === Number(cardId)) : null;
    state.modal = {
      kind: "editor",
      cardId: card ? card.id : null,
      draft: card
        ? {
            type: card.type,
            deckId: card.deckId,
            difficulty: card.difficulty,
            tags: [...card.tags],
            promptHtml: card.promptHtml || `<p>${FC.esc(card.promptText)}</p>`,
            answerHtml: card.answerHtml || "<p>输入参考答案…</p>",
            explanationHtml: card.explanationHtml || "<p></p>",
          }
        : {
            type: "qa",
            deckId: state.activeDeckId || 1,
            difficulty: "standard",
            tags: ["新建"],
            promptHtml: "<p>什么是虚拟内存的局部性原理？</p>",
            answerHtml:
              "<p>包含<b>时间局部性</b>与<b>空间局部性</b>，是缓存与分页机制高效工作的理论前提。</p>",
            explanationHtml: "<p></p>",
          },
    };
  }

  function applyScene(scene) {
    state.scene = scene;
    state.modal = null;
    state.review = null;
    if (scene === "overview") {
      state.activeDeckId = null;
      state.statsOpen = true;
    } else if (scene === "schedule") {
      state.activeDeckId = null;
      state.statsOpen = false;
      openScheduleModal(1);
    } else if (scene === "relearn") {
      state.review = FC.createReviewSession(state, 1, [104, 101, 102]);
      state.review.revealed = true;
      state.review.choicePick = "o2";
    } else if (scene === "rich") {
      state.clozeMode = "type";
      state.fuzzyCloze = true;
      state.review = FC.createReviewSession(state, null, [103, 101, 102]);
    } else if (scene === "editor") {
      state.activeDeckId = 1;
      state.statsOpen = false;
      openEditorModal(101);
    } else if (scene === "deck") {
      state.activeDeckId = 1;
      state.statsOpen = false;
      state.batchMode = true;
      state.selectedIds = new Set([101, 102]);
    }
    render();
  }

  function render() {
    document.documentElement.setAttribute("data-mode", state.mode);
    document.getElementById("modeBtn").textContent = state.mode === "light" ? "深色" : "浅色";
    document.querySelectorAll("#scenes button").forEach(b => {
      b.classList.toggle("on", b.dataset.scene === state.scene);
    });
    const b = BANNERS[state.scene] || BANNERS.overview;
    document.getElementById("sceneBanner").innerHTML =
      `<span>${b.text}</span><span class="scene-try">${b.try}</span>`;

    const stage = document.getElementById("stage");
    if (state.scene === "mobile") stage.innerHTML = FC.renderMobileScene(state);
    else if (state.review) stage.innerHTML = FC.renderDesktopReview(state);
    else stage.innerHTML = FC.renderDesktopMain(state);

    document.getElementById("modalRoot").innerHTML = FC.renderModal(state);
  }

  function submitDesktopRating(rating) {
    const rev = state.review;
    const item = rev && rev.queue[rev.index];
    if (!rev || !item || !rev.revealed) return;
    const card = state.cards.find(c => c.id === item.cardId);
    const cfg = FC.getEffectiveSchedule(state, card.deckId);
    const est = FC.estimateIntervals(
      { ...card, inLearning: item.bucket === "learning", stepIndex: item.stepIndex },
      cfg
    )[rating];

    const snapshot = {
      queue: rev.queue.map(x => ({ ...x })),
      index: rev.index,
      dist: { ...rev.dist },
      rating,
    };
    rev.history.push(snapshot);
    rev.dist[rating] += 1;

    if (est.relearn) {
      const nextItem = {
        cardId: item.cardId,
        bucket: "learning",
        relearnCount: item.relearnCount + 1,
        stepIndex: rating === "again" ? 0 : item.stepIndex + 1,
      };
      const insertAt = Math.min(rev.queue.length, rev.index + 3);
      rev.queue.splice(insertAt, 0, nextItem);
      toast(`已排入本轮重考（${est.label}，${insertAt - rev.index - 1} 张后再次出现）`, {
        tone: "warn",
      });
    } else {
      toast(
        `已评分「${rating === "good" ? "记得" : rating === "easy" ? "轻松" : "模糊"}」，下次 ${est.label}`,
        { tone: "ok" }
      );
    }

    rev.index += 1;
    rev.revealed = false;
    rev.choicePick = null;
    rev.boolPick = null;
    rev.qaInput = "";
    rev.clozeInputs = {};
    rev.clozeRevealed = {};
    rev.hintOpen = false;
    rev.refDrawerOpen = false;
    render();
  }

  function undoDesktopRating() {
    const rev = state.review;
    if (!rev || !rev.history.length) return;
    const prev = rev.history.pop();
    rev.queue = prev.queue;
    rev.index = prev.index;
    rev.dist = prev.dist;
    rev.revealed = false;
    toast("已撤销上一次评分，并还原重考队列");
    render();
  }

  document.addEventListener("click", e => {
    const sceneBtn = e.target.closest("#scenes button[data-scene]");
    if (sceneBtn) {
      applyScene(sceneBtn.dataset.scene);
      return;
    }
    if (e.target.id === "modeBtn") {
      state.mode = state.mode === "light" ? "dark" : "light";
      render();
      return;
    }
    if (e.target.id === "resetBtn") {
      const cur = state.scene;
      state = FC.createInitialState();
      applyScene(cur);
      toast("已重置设计稿示例状态");
      return;
    }

    const actEl = e.target.closest("[data-act]");
    if (!actEl) return;
    if (actEl.dataset.stop) e.stopPropagation();
    const act = actEl.dataset.act;

    switch (act) {
      case "toggle-stats":
        state.statsOpen = !state.statsOpen;
        render();
        break;
      case "pick-heat":
        state.heatSelected = Number(actEl.dataset.idx);
        render();
        break;
      case "bump-new":
        state.extraNewAdded += 10;
        toast("已为今日临时追加 10 张新卡（仅今日有效）", { tone: "ok" });
        render();
        break;
      case "open-deck":
        state.activeDeckId = actEl.dataset.deck ? Number(actEl.dataset.deck) : null;
        state.batchMode = false;
        state.selectedIds.clear();
        render();
        break;
      case "start-review": {
        const dId = actEl.dataset.deck ? Number(actEl.dataset.deck) : null;
        state.review = FC.createReviewSession(state, dId);
        render();
        break;
      }
      case "open-schedule":
        openScheduleModal(actEl.dataset.deck || null);
        render();
        break;
      case "open-editor":
        state.mobile.sheet = null;
        openEditorModal(actEl.dataset.id || null);
        render();
        break;
      case "close-modal":
        state.modal = null;
        render();
        break;
      case "sched-scope":
        openScheduleModal(actEl.dataset.val === "global" ? null : Number(actEl.dataset.val));
        render();
        break;
      case "sched-save": {
        const m = state.modal;
        if (m.scope === "global") state.schedule = { ...state.schedule, ...m.draft };
        else {
          const dk = state.decks.find(d => d.id === Number(m.scope));
          if (dk)
            dk.override = m.overrideOn
              ? { retention: m.draft.retention, dailyNew: m.draft.dailyNew }
              : null;
        }
        state.modal = null;
        toast("调度设置已保存，队列预算与间隔预览已更新", { tone: "ok" });
        render();
        break;
      }
      case "ed-type":
        state.modal.draft.type = actEl.dataset.val;
        render();
        break;
      case "ed-diff":
        state.modal.draft.difficulty = actEl.dataset.val;
        render();
        break;
      case "ed-insert": {
        const field = actEl.dataset.target;
        const snip = actEl.dataset.snip;
        const htmlMap = {
          bold: " <b>重点概念</b> ",
          code: " <code class='code-inline'>O(log n)</code> ",
          math: " <span class='math-inline'>R(t) = (1 + t / 9S)<sup>−1</sup></span> ",
          codeblock:
            "<pre class='code-block'>function schedule(s, d, grade) { /* FSRS-6 */ }</pre>",
          list: "<ul><li>核心要点一</li><li>核心要点二</li></ul>",
          blank: " <span class='cloze-tap'>[ 填空 ]</span> ",
        };
        const key = field + "Html";
        state.modal.draft[key] = (state.modal.draft[key] || "") + (htmlMap[snip] || "");
        render();
        break;
      }
      case "ed-reset-progress": {
        const c = state.cards.find(x => x.id === state.modal.cardId);
        if (!c) break;
        const backup = {
          status: c.status,
          stability: c.stability,
          reviews: c.reviews,
          lapses: c.lapses,
          dueLabel: c.dueLabel,
        };
        c.status = "new";
        c.stability = null;
        c.reviews = 0;
        c.lapses = 0;
        c.dueLabel = "新卡";
        toast("已重置记忆进度，重新作为新卡学习", {
          action: "撤销",
          onAction: () => {
            Object.assign(c, backup);
            render();
          },
        });
        render();
        break;
      }
      case "ed-save":
        toast("闪卡富文本内容已保存", { tone: "ok" });
        state.modal = null;
        render();
        break;

      case "set-filter":
        state.deckFilter[actEl.dataset.key] = actEl.dataset.val;
        render();
        break;
      case "toggle-batch":
        state.batchMode = !state.batchMode;
        if (!state.batchMode) state.selectedIds.clear();
        render();
        break;
      case "toggle-card-sel": {
        const id = Number(actEl.dataset.id);
        state.batchMode = true;
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        render();
        break;
      }
      case "batch-select-all": {
        const deckCards = state.cards.filter(c => c.deckId === state.activeDeckId);
        const allIn = deckCards.every(c => state.selectedIds.has(c.id));
        state.selectedIds = allIn ? new Set() : new Set(deckCards.map(c => c.id));
        render();
        break;
      }
      case "open-batch-move":
        state.modal = { kind: "batch-move" };
        render();
        break;
      case "do-batch-move": {
        const target = Number(actEl.dataset.deck);
        const ids = [...state.selectedIds];
        const prevMap = new Map(ids.map(id => [id, state.cards.find(c => c.id === id).deckId]));
        ids.forEach(id => {
          state.cards.find(c => c.id === id).deckId = target;
        });
        state.modal = null;
        state.selectedIds.clear();
        state.batchMode = false;
        toast(`已移动 ${ids.length} 张闪卡`, {
          tone: "ok",
          action: "撤销",
          onAction: () => {
            prevMap.forEach((d, id) => {
              state.cards.find(c => c.id === id).deckId = d;
            });
            render();
          },
        });
        render();
        break;
      }
      case "open-batch-tag":
        state.modal = { kind: "batch-tag" };
        render();
        break;
      case "do-batch-tag": {
        const tag = actEl.dataset.tag;
        const sel = state.cards.filter(c => state.selectedIds.has(c.id));
        const allHave = sel.every(c => c.tags.includes(tag));
        sel.forEach(c => {
          if (allHave) c.tags = c.tags.filter(t => t !== tag);
          else if (!c.tags.includes(tag)) c.tags.push(tag);
        });
        render();
        break;
      }
      case "batch-suspend": {
        const sel = state.cards.filter(c => state.selectedIds.has(c.id));
        const allSusp = sel.every(c => c.status === "suspended");
        sel.forEach(c => {
          c.status = allSusp ? (c.reviews ? "review" : "new") : "suspended";
          c.dueLabel = c.status === "suspended" ? "已暂停" : c.reviews ? "已到期" : "新卡";
        });
        toast(allSusp ? `已恢复 ${sel.length} 张闪卡` : `已暂停 ${sel.length} 张闪卡`, {
          tone: "ok",
        });
        render();
        break;
      }
      case "batch-diff":
        state.cards
          .filter(c => state.selectedIds.has(c.id))
          .forEach(c => {
            c.difficulty = "advanced";
          });
        toast(`已将 ${state.selectedIds.size} 张设为进阶`, { tone: "ok" });
        render();
        break;
      case "batch-delete": {
        const ids = new Set(state.selectedIds);
        const removed = state.cards.filter(c => ids.has(c.id));
        state.cards = state.cards.filter(c => !ids.has(c.id));
        state.selectedIds.clear();
        state.batchMode = false;
        toast(`已删除 ${removed.length} 张闪卡（5 秒内可撤销）`, {
          tone: "warn",
          action: "撤销",
          onAction: () => {
            state.cards.push(...removed);
            render();
          },
        });
        render();
        break;
      }

      // 桌面复习
      case "rev-exit":
        state.review = null;
        render();
        break;
      case "set-cloze-mode":
        state.clozeMode = actEl.dataset.val;
        if (state.review) state.review.revealed = false;
        render();
        break;
      case "toggle-fuzzy":
        state.fuzzyCloze = !state.fuzzyCloze;
        render();
        break;
      case "rev-tap-blank":
        state.review.clozeRevealed[actEl.dataset.bid] =
          !state.review.clozeRevealed[actEl.dataset.bid];
        render();
        break;
      case "rev-fill-fuzzy":
        state.review.clozeInputs = { b1: "n!", b2: "O(n lgo n)" };
        state.review.revealed = true;
        toast("已填入带 1 处拼写偏差的样例「O(n lgo n)」，宽松判分自动容错");
        render();
        break;
      case "rev-hint":
        state.review.hintOpen = true;
        render();
        break;
      case "rev-pick-opt":
        state.review.choicePick = actEl.dataset.oid;
        state.review.revealed = true;
        render();
        break;
      case "rev-reveal":
        state.review.revealed = true;
        render();
        break;
      case "rev-rate":
        submitDesktopRating(actEl.dataset.rating);
        break;
      case "rev-undo":
        undoDesktopRating();
        break;
      case "rev-toggle-ref":
        state.review.refDrawerOpen = !state.review.refDrawerOpen;
        render();
        break;
      case "rev-cite":
        toast("跳转原文出处：" + actEl.dataset.label);
        break;
      case "rev-skip": {
        const rev = state.review;
        const cur = rev.queue.splice(rev.index, 1)[0];
        rev.queue.push(cur);
        rev.revealed = false;
        toast("已移至本轮队尾");
        render();
        break;
      }
      case "rev-suspend": {
        const rev = state.review;
        const cur = rev.queue.splice(rev.index, 1)[0];
        const card = state.cards.find(c => c.id === cur.cardId);
        const prevStatus = card.status;
        card.status = "suspended";
        card.dueLabel = "已暂停";
        rev.revealed = false;
        toast("已暂停本卡并移出队列", {
          action: "撤销",
          onAction: () => {
            card.status = prevStatus;
            rev.queue.splice(rev.index, 0, cur);
            render();
          },
        });
        render();
        break;
      }

      // 移动端双屏
      case "m-flip":
        state.mobile.flipped = true;
        render();
        break;
      case "m-reset":
        state.mobile.revIndex = 0;
        state.mobile.flipped = false;
        state.mobile.queue = [101, 102, 104];
        state.mobile.history = [];
        state.mobile.relearned = {};
        render();
        break;
      case "m-rate": {
        const m = state.mobile;
        const cid = m.queue[m.revIndex];
        const rating = actEl.dataset.rating;
        m.history.push({
          queue: [...m.queue],
          revIndex: m.revIndex,
          rating,
          relearned: { ...(m.relearned || {}) },
        });
        if (rating === "again") {
          m.relearned = m.relearned || {};
          m.relearned[cid] = true;
          m.queue.splice(Math.min(m.queue.length, m.revIndex + 2), 0, cid);
          toast("移动端：忘记 → 已排入本批重考", { tone: "warn" });
        } else if (rating === "good") {
          toast("移动端：记得 Good（右滑默认档，避免误评 Easy 拉爆间隔）", { tone: "ok" });
        }
        m.revIndex += 1;
        m.flipped = false;
        render();
        break;
      }
      case "m-undo": {
        const prev = state.mobile.history.pop();
        if (!prev) break;
        state.mobile.queue = prev.queue;
        state.mobile.revIndex = prev.revIndex;
        state.mobile.relearned = prev.relearned;
        state.mobile.flipped = false;
        toast("移动端：已撤销上一张评分");
        render();
        break;
      }
      case "m-open-rev-menu":
        state.mobile.sheet = "rev-menu";
        render();
        break;
      case "m-close-sheet":
        state.mobile.sheet = null;
        render();
        break;
      case "m-rev-edit":
        state.mobile.sheet = null;
        openEditorModal(state.mobile.queue[state.mobile.revIndex]);
        render();
        break;
      case "m-rev-suspend": {
        const m = state.mobile;
        const cid = m.queue.splice(m.revIndex, 1)[0];
        const card = state.cards.find(c => c.id === cid);
        card.status = "suspended";
        card.dueLabel = "已暂停";
        m.sheet = null;
        m.flipped = false;
        toast("已暂停本卡，右屏「已暂停」计数同步 +1");
        render();
        break;
      }
      case "m-rev-skip": {
        const m = state.mobile;
        const cid = m.queue.splice(m.revIndex, 1)[0];
        m.queue.push(cid);
        m.sheet = null;
        m.flipped = false;
        toast("已移至本批队尾");
        render();
        break;
      }
      case "m-cite":
        toast("移动端打开出处：" + actEl.dataset.label);
        break;
      case "m-deck-filter":
        state.mobile.deckStatus = actEl.dataset.val;
        render();
        break;
      case "m-open-card-menu":
        state.mobile.deckCardMenuId = Number(actEl.dataset.id);
        state.mobile.sheet = "card-menu";
        render();
        break;
      case "m-toggle-suspend-card": {
        const card = state.cards.find(c => c.id === Number(actEl.dataset.id));
        if (card) {
          const isSusp = card.status === "suspended";
          card.status = isSusp ? (card.reviews ? "review" : "new") : "suspended";
          card.dueLabel = isSusp ? (card.reviews ? "已到期" : "新卡") : "已暂停";
          toast(isSusp ? "已恢复复习（保留原稳定性）" : "已暂停复习", { tone: "ok" });
        }
        state.mobile.sheet = null;
        render();
        break;
      }
    }
  });

  document.addEventListener("input", e => {
    const t = e.target;
    if (t.dataset.input === "deck-search") {
      state.deckFilter.search = t.value;
      render();
      const el = document.querySelector('[data-input="deck-search"]');
      if (el) {
        el.focus();
        el.setSelectionRange(t.value.length, t.value.length);
      }
    } else if (t.dataset.input === "cloze" && state.review) {
      state.review.clozeInputs[t.dataset.bid] = t.value;
    } else if (t.dataset.input === "qa-answer" && state.review) {
      state.review.qaInput = t.value;
    } else if (t.dataset.sched && state.modal && state.modal.kind === "schedule") {
      const k = t.dataset.sched;
      state.modal.draft[k] =
        k === "retention"
          ? Number(t.value)
          : k === "dailyNew" || k === "dailyReview" || k === "maxInterval"
            ? Number(t.value)
            : t.value;
      const pos = t.selectionStart;
      render();
      const el = document.querySelector(`[data-sched="${k}"]`);
      if (el) {
        el.focus();
        if (pos != null && el.setSelectionRange)
          try {
            el.setSelectionRange(pos, pos);
          } catch {}
      }
    } else if (t.dataset.edField && state.modal && state.modal.kind === "editor") {
      state.modal.draft[t.dataset.edField + "Html"] = t.innerHTML;
    }
  });

  document.addEventListener("change", e => {
    const t = e.target;
    if (t.dataset.select) {
      state.deckFilter[t.dataset.select] = t.value;
      render();
    } else if (t.dataset.change === "sched-override" && state.modal) {
      state.modal.overrideOn = t.checked;
      render();
    } else if (t.dataset.sched && state.modal && state.modal.kind === "schedule") {
      state.modal.draft[t.dataset.sched] = t.value;
      render();
    } else if (t.dataset.schedChk && state.modal) {
      state.modal.draft[t.dataset.schedChk] = t.checked;
      render();
    } else if (t.dataset.edSelect && state.modal) {
      state.modal.draft[t.dataset.edSelect] = Number(t.value);
    }
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      if (state.modal) {
        state.modal = null;
        render();
        return;
      }
      if (state.batchMode) {
        state.batchMode = false;
        state.selectedIds.clear();
        render();
        return;
      }
      if (state.review) {
        state.review = null;
        render();
        return;
      }
    }
    if (!state.review || state.modal) return;
    if (["INPUT", "TEXTAREA"].includes(e.target.tagName) || e.target.isContentEditable) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undoDesktopRating();
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      if (!state.review.revealed) {
        state.review.revealed = true;
        render();
      } else submitDesktopRating("good");
    }
    if (state.review.revealed && ["1", "2", "3", "4"].includes(e.key)) {
      const map = { 1: "again", 2: "hard", 3: "good", 4: "easy" };
      submitDesktopRating(map[e.key]);
    }
    if (e.key.toLowerCase() === "e") {
      const cur = state.review.queue[state.review.index];
      if (cur) {
        openEditorModal(cur.cardId);
        render();
      }
    }
    if (e.key.toLowerCase() === "s") {
      const btn = document.querySelector('[data-act="rev-suspend"]');
      if (btn) btn.click();
    }
  });

  applyScene("overview");
})(window.FC);

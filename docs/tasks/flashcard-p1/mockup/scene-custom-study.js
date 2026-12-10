// Scene 2 & Scene 3: 自定义学习 / 考前突击构建器 + 沉浸复习（练习模式 / 今日搁置 Bury / 改期 / 水蛭提醒）
window.P1SceneCustomStudy = (() => {
  const PRESETS = [
    {
      id: "cram",
      title: "考前全量突击",
      desc: "所选卡组（含子组）全部非暂停卡，无视到期时间",
      badge: "最常用",
    },
    {
      id: "recent-wrong",
      title: "近期错题重刷",
      desc: "近 7 天点过「忘记」的卡片，优先薄弱项",
      badge: "查漏",
    },
    {
      id: "leech",
      title: "易忘卡（水蛭）专练",
      desc: "累计遗忘次数 ≥ 阈值的难啃卡片集中突破",
      badge: "攻坚",
    },
    {
      id: "tag",
      title: "按标签专题刷",
      desc: "跨卡组抽取某个专题标签（如 #内存 #面试）",
      badge: "专题",
    },
    {
      id: "ahead",
      title: "提前复习未来到期",
      desc: "把未来 3 天内到期的卡片提前拉到今天",
      badge: "预习",
    },
  ];

  function filterCustomCards(state) {
    const f = state.customFilter;
    const subIds = f.deckId
      ? new Set(window.P1SceneHierarchy.getSubtreeIds(state.decks, f.deckId))
      : null;
    return state.cards.filter(c => {
      if (subIds && !subIds.has(c.deckId)) return false;
      if (f.preset === "recent-wrong" && !c.recentWrong) return false;
      if (f.preset === "leech" && c.lapses < state.leechThreshold) return false;
      if (f.preset === "ahead" && c.dueDays > 3) return false;
      if (f.tag && !c.tags.includes(f.tag)) return false;
      return true;
    });
  }

  function renderBuilder(state, api) {
    const f = state.customFilter;
    const matched = filterCustomCards(state);
    const allTags = [...new Set(state.cards.flatMap(c => c.tags))];
    const deckOpts = state.decks
      .map(d => {
        const path = window.P1SceneHierarchy.getBreadcrumb(state.decks, d.id)
          .map(x => x.name)
          .join(" / ");
        return `<option value="${d.id}" ${f.deckId === d.id ? "selected" : ""}>${path}</option>`;
      })
      .join("");

    return api.desktopShell({
      badge: matched.length,
      topSub: "按场景组建临时复习队列 · 默认练习模式绝不污染 FSRS 记忆曲线",
      topActions: `<button type="button" class="btn secondary sm" data-back-overview>返回总览</button>`,
      pills: "",
      body: `
        <div class="custom-grid">
          <div class="preset-col">
            <div style="font-size:11.5px;font-weight:600;color:var(--tau-ink-3);padding:0 4px 4px">快捷场景</div>
            ${PRESETS.map(
              p => `
              <button type="button" class="preset-card ${f.preset === p.id ? "on" : ""}" data-preset="${p.id}">
                <div class="p-title"><span>${p.title}</span><span class="chip">${p.badge}</span></div>
                <div class="p-desc">${p.desc}</div>
              </button>
            `
            ).join("")}
          </div>
          <div class="filter-col">
            <div class="field-row">
              <div class="field-label">范围卡组</div>
              <select class="select" id="csDeck" style="width:100%">
                <option value="">全部卡组</option>
                ${deckOpts}
              </select>
            </div>
            <div class="field-row">
              <div class="field-label">标签筛选</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                <button type="button" class="pill ${!f.tag ? "on" : ""}" data-cs-tag="">不限</button>
                ${allTags.map(t => `<button type="button" class="pill ${f.tag === t ? "on" : ""}" data-cs-tag="${t}">#${t}</button>`).join("")}
              </div>
            </div>
            <div class="field-row">
              <div class="field-label">排序与上限</div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <div class="seg">
                  <button type="button" class="${f.order === "weakest" ? "on" : ""}" data-cs-order="weakest">最易忘优先</button>
                  <button type="button" class="${f.order === "random" ? "on" : ""}" data-cs-order="random">随机打乱</button>
                  <button type="button" class="${f.order === "due" ? "on" : ""}" data-cs-order="due">按到期时间</button>
                </div>
                <div class="seg">
                  <button type="button" class="${f.limit === 20 ? "on" : ""}" data-cs-limit="20">20 张</button>
                  <button type="button" class="${f.limit === 50 ? "on" : ""}" data-cs-limit="50">50 张</button>
                  <button type="button" class="${f.limit === 0 ? "on" : ""}" data-cs-limit="0">全部</button>
                </div>
              </div>
            </div>
            <div class="field-row">
              <div class="field-label">排期影响</div>
              <div class="mode-cards">
                <button type="button" class="mode-card ${f.practiceOnly ? "on" : ""}" data-cs-mode="practice">
                  <b>练习模式（推荐）</b>
                  <span>不修改 FSRS 稳定度与到期日，答错仅在本轮重练，考前刷题零负担</span>
                </button>
                <button type="button" class="mode-card ${!f.practiceOnly ? "on" : ""}" data-cs-mode="scheduled">
                  <b>正常计入排期</b>
                  <span>按 FSRS-6 更新真实到期日，适合把明天到期的卡提前完成</span>
                </button>
              </div>
            </div>
            <div class="custom-foot">
              <div>
                <div style="font-size:14px;font-weight:600" class="tnum">匹配 ${matched.length} 张卡片 · 预计 ${Math.max(1, Math.round(matched.length * 0.5))} 分钟</div>
                <div style="font-size:11.5px;color:var(--tau-ink-3)">${f.practiceOnly ? "本轮评分不改动数据库排期，结束后直接回到原计划" : "本轮评分将实时写入 FSRS 排期"}</div>
              </div>
              <button type="button" class="btn primary" id="startCustomStudy" ${matched.length === 0 ? "disabled" : ""}>
                ${f.practiceOnly ? `开始练习（${matched.length} 张）` : `开始突击复习（${matched.length} 张）`}
              </button>
            </div>
          </div>
        </div>
      `,
    });
  }

  function bindBuilder(root, state, api) {
    root
      .querySelector("[data-back-overview]")
      ?.addEventListener("click", () => api.setScene("hierarchy"));
    root.querySelectorAll("[data-preset]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.customFilter.preset = btn.dataset.preset;
        state.customFilter.practiceOnly = btn.dataset.preset !== "ahead";
        api.render();
      });
    });
    root.querySelector("#csDeck")?.addEventListener("change", e => {
      state.customFilter.deckId = e.target.value ? Number(e.target.value) : null;
      api.render();
    });
    root.querySelectorAll("[data-cs-tag]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.customFilter.tag = btn.dataset.csTag;
        api.render();
      });
    });
    root.querySelectorAll("[data-cs-order]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.customFilter.order = btn.dataset.csOrder;
        api.render();
      });
    });
    root.querySelectorAll("[data-cs-limit]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.customFilter.limit = Number(btn.dataset.csLimit);
        api.render();
      });
    });
    root.querySelectorAll("[data-cs-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.customFilter.practiceOnly = btn.dataset.csMode === "practice";
        api.render();
      });
    });
    root.querySelector("#startCustomStudy")?.addEventListener("click", () => {
      const matched = filterCustomCards(state);
      state.sessionQueue = matched.map(c => c.id);
      state.sessionIndex = 0;
      state.sessionRevealed = true;
      state.sessionMode = state.customFilter.practiceOnly ? "practice" : "scheduled";
      state.sessionTitle =
        PRESETS.find(p => p.id === state.customFilter.preset)?.title || "自定义学习";
      api.setScene("session");
    });
  }

  function renderSession(state, api) {
    const queue = state.sessionQueue.filter(id => {
      const card = state.cards.find(c => c.id === id);
      return card && !card.buried;
    });
    const currentId = queue[state.sessionIndex % Math.max(1, queue.length)];
    const card = state.cards.find(c => c.id === currentId) || state.cards[0];
    const deck = state.decks.find(d => d.id === card.deckId);
    const isPractice = state.sessionMode === "practice";
    const isLeech = card.lapses >= state.leechThreshold;

    return api.desktopShell({
      badge: queue.length,
      topSub: "按 B 今日搁置（明日 04:00 自动恢复）· 右侧可改期 · 累计遗忘达阈值给出水蛭提醒",
      topActions: `
        <div class="seg">
          <button type="button" class="${isPractice ? "on" : ""}" data-switch-mode="practice">练习模式</button>
          <button type="button" class="${!isPractice ? "on" : ""}" data-switch-mode="scheduled">常规复习</button>
        </div>
      `,
      pills: "",
      body: `
        <div style="height:2px;background:var(--tau-bg-track)">
          <div style="height:100%;width:${Math.round(((state.sessionIndex + 1) / Math.max(1, queue.length)) * 100)}%;background:var(--tau-accent)"></div>
        </div>
        <div class="review-head">
          <button type="button" class="btn sm ghost" data-exit-session>✕ 结束</button>
          <span style="font-size:12.5px;color:var(--tau-ink-2);font-weight:500">${state.sessionTitle}</span>
          ${isPractice ? `<span class="chip info">练习模式 · 不改 FSRS 排期</span>` : `<span class="chip ok">计入 FSRS 排期</span>`}
          <span style="flex:1"></span>
          <span class="tnum" style="font-size:12px;color:var(--tau-ink-2)"><b>${Math.min(state.sessionIndex + 1, queue.length)}</b> / ${queue.length}</span>
        </div>

        <div class="review-stage">
          ${
            isLeech
              ? `
            <div class="leech-banner">
              <span>⚠ 这张卡已累计遗忘 ${card.lapses} 次（水蛭卡），建议拆成更小的卡片或补充记忆锚点</span>
              <div style="display:flex;gap:6px;flex:none">
                <button type="button" class="btn sm secondary" data-leech-edit="${card.id}">去拆分编辑</button>
                <button type="button" class="btn sm ghost" data-leech-bury="${card.id}">今日搁置</button>
              </div>
            </div>
          `
              : ""
          }
          <div class="review-meta">
            <span>${deck ? `${deck.emoji} ${deck.name}` : ""}</span>
            <span>·</span>
            <span>${window.P1Data.TYPE_LABELS[card.type]}</span>
            <span>·</span>
            <span>稳定度 ${card.stability ?? "新卡"}${card.stability ? " 天" : ""}</span>
            <span>·</span>
            <span>遗忘 ${card.lapses} 次</span>
            <span style="flex:1"></span>
            <button type="button" class="btn sm ghost" data-bury-card="${card.id}" title="快捷键 B：隐藏至明日 04:00">今日搁置 (B)</button>
            <button type="button" class="btn sm ghost" data-reschedule-card="${card.id}">手动改期</button>
          </div>
          <div class="review-prompt">${card.prompt}</div>
          ${
            state.sessionRevealed
              ? `
            <div class="review-back">
              <div style="font-size:11.5px;color:var(--tau-ink-3);margin-bottom:4px">参考答案</div>
              <div style="font-size:14.5px;line-height:1.7">${card.answer}</div>
            </div>
          `
              : ""
          }
        </div>

        <div class="review-dock">
          ${
            state.sessionRevealed
              ? `
            <div class="rate-grid">
              <button type="button" class="rate-btn r-hard" data-rate="hard">
                <b style="color:var(--tau-danger)">忘记</b>
                <small>${isPractice ? "本轮重练" : "10 分钟后（重学）"}</small>
              </button>
              <button type="button" class="rate-btn" data-rate="struggle">
                <b style="color:var(--tau-warn)">模糊</b>
                <small>${isPractice ? "本轮末尾再看" : "1 天后"}</small>
              </button>
              <button type="button" class="rate-btn r-good" data-rate="normal">
                <b style="color:var(--tau-accent-text)">记得</b>
                <small>${isPractice ? "本轮完成 · 不改排期" : "4 天后"}</small>
              </button>
              <button type="button" class="rate-btn" data-rate="easy">
                <b style="color:var(--tau-ok)">轻松</b>
                <small>${isPractice ? "本轮完成 · 不改排期" : "9 天后"}</small>
              </button>
            </div>
          `
              : `<button type="button" class="btn primary" style="width:100%;justify-content:center;height:40px" id="revealBtn">显示答案（空格）</button>`
          }
          <div class="key-hints">
            <span><span class="kbd">1–4</span>评分</span>
            <span><span class="kbd">B</span>今日搁置</span>
            <span><span class="kbd">E</span>编辑</span>
            <span><span class="kbd">S</span>永久暂停</span>
            <span><span class="kbd">⌘Z</span>撤销</span>
          </div>
        </div>
      `,
    });
  }

  function bindSession(root, state, api) {
    root
      .querySelector("[data-exit-session]")
      ?.addEventListener("click", () => api.setScene("custom"));
    root.querySelectorAll("[data-switch-mode]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.sessionMode = btn.dataset.switchMode;
        api.render();
      });
    });
    root.querySelector("#revealBtn")?.addEventListener("click", () => {
      state.sessionRevealed = true;
      api.render();
    });
    root.querySelectorAll("[data-bury-card], [data-leech-bury]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.buryCard || btn.dataset.leechBury);
        const card = state.cards.find(c => c.id === id);
        if (!card) return;
        card.buried = true;
        api.toast("已搁置至明日 04:00（下一学习日自动恢复）", "撤销", () => {
          card.buried = false;
          api.render();
        });
        api.render();
      });
    });
    root.querySelectorAll("[data-reschedule-card]").forEach(btn => {
      btn.addEventListener("click", () =>
        api.openRescheduleModal(Number(btn.dataset.rescheduleCard))
      );
    });
    root.querySelectorAll("[data-leech-edit]").forEach(btn => {
      btn.addEventListener("click", () => api.toast("将打开卡片编辑器以拆分或重写该水蛭卡"));
    });
    root.querySelectorAll("[data-rate]").forEach(btn => {
      btn.addEventListener("click", () => {
        const rating = btn.dataset.rate;
        const queue = state.sessionQueue.filter(id => !state.cards.find(c => c.id === id)?.buried);
        const curId = queue[state.sessionIndex % Math.max(1, queue.length)];
        const card = state.cards.find(c => c.id === curId);
        if (rating === "hard" && card) {
          if (state.sessionMode === "scheduled") card.lapses += 1;
          api.toast(
            state.sessionMode === "practice"
              ? "已记为未掌握，稍后本轮重练（原 FSRS 排期未变）"
              : card.lapses >= state.leechThreshold
                ? `已累计遗忘 ${card.lapses} 次，已标记为易忘卡（水蛭）`
                : "已排入 10 分钟重学步"
          );
        } else {
          api.toast(
            state.sessionMode === "practice"
              ? "练习通过 · 原 FSRS 排期保持不变"
              : "评分已写入 FSRS-6 排期"
          );
        }
        state.sessionIndex = (state.sessionIndex + 1) % Math.max(1, queue.length);
        api.render();
      });
    });
  }

  return { renderBuilder, bindBuilder, renderSession, bindSession };
})();

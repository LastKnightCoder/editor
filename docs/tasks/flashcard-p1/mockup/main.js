// P1 交互设计稿主入口：状态管理、场景切换、改期弹窗、Toast 撤销与明暗主题切换
(() => {
  const BANNERS = {
    hierarchy: {
      title: "场景 1 · 层级卡组与聚合复习",
      desc: "不加第二条侧栏：总览直接用可折叠树形行，顶栏只保留顶层卡组 pills；进入父卡组后通过面包屑与子组 chips 钻取。",
      chips: ["点击 ▸/▾ 展开折叠", "点击行进入子树视图", "点 ＋ 新建子卡组"],
    },
    custom: {
      title: "场景 2 · 自定义学习 / 考前突击",
      desc: "一键选择 5 个高频场景或自由组合卡组/标签/排序；默认「练习模式」不改 FSRS 排期，点击右下主按钮直接试跑场景 3。",
      chips: ["切换快捷场景", "切换练习模式 / 计入排期", "点「开始练习」直达复习"],
    },
    session: {
      title: "场景 3 · 复习中今日搁置（Bury）/ 手动改期 / 水蛭提醒",
      desc: "练习模式顶栏明确标注且按钮不显示误导性多天间隔；按 B 或点「今日搁置」推到明日 04:00 自动恢复并支持 Toast 撤销。",
      chips: ["点「今日搁置 (B)」体验撤销", "点「手动改期」", "切回常规复习看水蛭提醒"],
    },
    analytics: {
      title: "场景 4 · 真实保留率（True Retention）与水蛭卡治理",
      desc: "剔除同轮学习步，对比幼年卡/成熟卡实际保留率与目标值；未来预测支持 7 / 30 / 90 天切换，右侧抽屉一键治理水蛭卡。",
      chips: ["切换 7/30/90 天预测", "点「水蛭阈值」改规则", "一键专攻易忘卡"],
    },
    virtual: {
      title: "场景 5 · 2,400 张大卡库虚拟列表与按需加载",
      desc: "模拟 2,400 张卡片的轻量摘要列表（零参考正文预加载），滑动列表观察右侧实际渲染 DOM 节点保持恒定，点击任意行演示按需单卡加载。",
      chips: ["快速滚动 2,400 行", "即时搜索 / 筛选易忘与搁置", "点击行看按需详情加载"],
    },
    mobile: {
      title: "场景 6 · 移动端 P1 对齐",
      desc: "保持暖纸轻卡片手感：主页折叠层级卡组、BottomSheet 承载自定义学习/搁置/改期，统计页同步真实保留率与 30/90 天预测。",
      chips: ["点 ▸ 展开移动子卡组", "切换统计 7/30/90 天", "体验底部改期与搁置"],
    },
  };

  function createInitialState() {
    return {
      scene: "hierarchy",
      decks: JSON.parse(JSON.stringify(window.P1Data.INITIAL_DECKS)),
      cards: JSON.parse(JSON.stringify(window.P1Data.SAMPLE_CARDS)),
      virtualCards: JSON.parse(JSON.stringify(window.P1Data.VIRTUAL_CARDS)),
      collapsedDecks: {},
      activeDeckId: null,
      subtreeFilter: "all",
      leechThreshold: 8,
      leechAction: "tag",
      desiredRetention: 0.9,
      retRange: "30d",
      forecastDays: 30,
      mobileForecastDays: 30,
      mobileTreeOpen: { 1: true },
      customFilter: {
        preset: "cram",
        deckId: 2,
        tag: "",
        order: "weakest",
        limit: 20,
        practiceOnly: true,
      },
      sessionQueue: [101, 103, 105, 102, 104],
      sessionIndex: 0,
      sessionRevealed: true,
      sessionMode: "practice",
      sessionTitle: "考前全量突击 · 操作系统",
      vSearch: "",
      vFilter: "all",
      vSelectedId: 10000,
      vScrollTop: 0,
      vHydrated: { 10000: true },
    };
  }

  let state = createInitialState();

  function desktopShell({ badge, topSub, topActions, pills, body }) {
    return `
      <div class="win">
        <aside class="rail">
          <div class="dots"><i></i><i></i><i></i></div>
          <div class="rail-btn" title="首页">🏠</div>
          <div class="rail-btn" title="卡片">📄</div>
          <div class="rail-btn on" title="闪卡复习">
            🧠
            <span class="rail-badge tnum">${badge > 99 ? "99+" : badge}</span>
          </div>
          <div class="rail-btn" title="待办">☑</div>
        </aside>
        <section class="workspace">
          <div class="topbar">
            <span class="topbar-title">闪卡复习</span>
            <span class="topbar-sub trunc">${topSub}</span>
            <span class="sp"></span>
            ${topActions || ""}
          </div>
          ${pills ? `<div class="pills">${pills}</div>` : ""}
          <div class="paper">${body}</div>
        </section>
      </div>
    `;
  }

  function toast(text, actionLabel, onAction) {
    const root = document.getElementById("toastRoot");
    if (!root) return;
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML = `<span>${text}</span>${actionLabel ? `<button type="button">${actionLabel}</button>` : ""}`;
    if (actionLabel && onAction) {
      el.querySelector("button").addEventListener("click", () => {
        onAction();
        el.remove();
      });
    }
    root.appendChild(el);
    window.setTimeout(() => el.remove(), actionLabel ? 5000 : 2800);
  }

  function closeModal() {
    const root = document.getElementById("modalRoot");
    if (root) root.innerHTML = "";
  }

  function openModal(innerHtml, onMount) {
    const root = document.getElementById("modalRoot");
    if (!root) return;
    root.innerHTML = `<div class="modal-backdrop"><div class="modal">${innerHtml}</div></div>`;
    const backdrop = root.querySelector(".modal-backdrop");
    const modal = root.querySelector(".modal");
    backdrop.addEventListener("click", e => {
      if (e.target === backdrop) closeModal();
    });
    modal
      .querySelectorAll("[data-close-modal]")
      .forEach(btn => btn.addEventListener("click", closeModal));
    onMount?.(modal);
  }

  function openRescheduleModal(cardId, isVirtual = false) {
    const target = isVirtual
      ? state.virtualCards.find(c => c.id === cardId)
      : state.cards.find(c => c.id === cardId);
    if (!target) return;
    const prevDays = target.dueDays;
    openModal(
      `
      <div class="modal-head">
        <h2>手动改期</h2>
        <button type="button" class="btn sm ghost" data-close-modal>✕</button>
      </div>
      <div class="modal-body">
        <div class="trunc" style="font-size:12.5px;color:var(--tau-ink-2)">${target.prompt}</div>
        <div class="field-row">
          <div class="field-label">快捷天数</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${[0, 1, 3, 7, 14, 30].map(d => `<button type="button" class="btn sm secondary" data-pick-day="${d}">${d === 0 ? "立即到期" : `${d} 天后`}</button>`).join("")}
          </div>
        </div>
        <div class="field-row">
          <div class="field-label">自定义天数</div>
          <div style="display:flex;align-items:center;gap:8px">
            <input class="input tnum" id="reschedDays" type="number" min="0" max="365" value="${Math.max(1, prevDays)}" style="width:100px" />
            <span style="font-size:12px;color:var(--tau-ink-3)">天后（自动对齐至 04:00 学习日切点）</span>
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--tau-ink-2);cursor:pointer">
          <input type="checkbox" id="syncStab" />
          同步将记忆稳定度调整为目标天数（默认关闭，仅移动到期时间）
        </label>
      </div>
      <div class="modal-foot">
        <button type="button" class="btn secondary" data-close-modal>取消</button>
        <button type="button" class="btn primary" id="confirmResched">应用改期</button>
      </div>
    `,
      modal => {
        const input = modal.querySelector("#reschedDays");
        modal.querySelectorAll("[data-pick-day]").forEach(btn => {
          btn.addEventListener("click", () => {
            input.value = btn.dataset.pickDay;
          });
        });
        modal.querySelector("#confirmResched").addEventListener("click", () => {
          const days = Math.max(0, Math.min(365, Number(input.value) || 0));
          const prevBuried = target.buried;
          target.dueDays = days;
          target.buried = false;
          closeModal();
          toast(
            days === 0 ? "已改期为立即到期" : `已改期至 ${days} 天后（04:00 释放）`,
            "撤销",
            () => {
              target.dueDays = prevDays;
              target.buried = prevBuried;
              render();
            }
          );
          render();
        });
      }
    );
  }

  const api = {
    desktopShell,
    toast,
    openModal,
    closeModal,
    openRescheduleModal,
    setScene(next) {
      state.scene = next;
      render();
    },
    render,
  };

  function render() {
    document.querySelectorAll("#scenes button").forEach(btn => {
      btn.classList.toggle("on", btn.dataset.scene === state.scene);
    });
    const info = BANNERS[state.scene];
    const banner = document.getElementById("sceneBanner");
    if (banner && info) {
      banner.innerHTML = `
        <div><strong>${info.title}</strong> · ${info.desc}</div>
        <div class="hint-chips">${info.chips.map(c => `<span class="hint-chip">${c}</span>`).join("")}</div>
      `;
    }
    const stage = document.getElementById("stage");
    if (!stage) return;
    if (state.scene === "hierarchy") {
      stage.innerHTML = window.P1SceneHierarchy.render(state, api);
      window.P1SceneHierarchy.bind(stage, state, api);
    } else if (state.scene === "custom") {
      stage.innerHTML = window.P1SceneCustomStudy.renderBuilder(state, api);
      window.P1SceneCustomStudy.bindBuilder(stage, state, api);
    } else if (state.scene === "session") {
      stage.innerHTML = window.P1SceneCustomStudy.renderSession(state, api);
      window.P1SceneCustomStudy.bindSession(stage, state, api);
    } else if (state.scene === "analytics") {
      stage.innerHTML = window.P1SceneAnalytics.render(state, api);
      window.P1SceneAnalytics.bind(stage, state, api);
    } else if (state.scene === "virtual") {
      stage.innerHTML = window.P1SceneVirtual.render(state, api);
      window.P1SceneVirtual.bind(stage, state, api);
    } else if (state.scene === "mobile") {
      stage.innerHTML = window.P1SceneMobile.render(state, api);
      window.P1SceneMobile.bind(stage, state, api);
    }
  }

  document.getElementById("scenes")?.addEventListener("click", e => {
    const btn = e.target.closest("button[data-scene]");
    if (!btn) return;
    state.scene = btn.dataset.scene;
    render();
  });

  document.getElementById("modeBtn")?.addEventListener("click", e => {
    const html = document.documentElement;
    const dark = html.dataset.mode === "dark";
    html.dataset.mode = dark ? "light" : "dark";
    e.currentTarget.textContent = dark ? "深色" : "浅色";
  });

  document.getElementById("resetBtn")?.addEventListener("click", () => {
    const curScene = state.scene;
    state = createInitialState();
    state.scene = curScene;
    toast("示例状态已重置");
    render();
  });

  document.addEventListener("keydown", e => {
    if (state.scene !== "session") return;
    if (
      e.target instanceof HTMLElement &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)
    )
      return;
    if (e.key === "b" || e.key === "B") {
      const btn = document.querySelector("[data-bury-card]");
      btn?.click();
    }
  });

  render();
})();

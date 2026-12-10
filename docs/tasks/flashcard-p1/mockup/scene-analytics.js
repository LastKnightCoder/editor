// Scene 4: 真实保留率（幼年/成熟 vs 目标对比）+ 水蛭卡诊断治理 + 7/30/90天负荷预测
window.P1SceneAnalytics = (() => {
  function pct(pass, fail) {
    const total = pass + fail;
    if (total === 0) return null;
    return Math.round((pass / total) * 100);
  }

  function renderForecast(values, days, hoverIndex) {
    const slice = values.slice(0, days);
    const max = Math.max(1, ...slice);
    const total = slice.reduce((a, b) => a + b, 0);
    const avg = Math.round(total / days);
    const peak = Math.max(...slice);
    return `
      <div class="forecast-bars">
        ${slice
          .map(
            (val, i) => `
          <div class="bar-col" data-fbar="${i}" title="第 ${i + 1} 天：${val} 张到期">
            <div class="bar" style="height:${Math.max(5, Math.round((val / max) * 100))}%;${hoverIndex === i ? "opacity:1;background:var(--tau-accent-hover)" : ""}"></div>
          </div>
        `
          )
          .join("")}
      </div>
      <div style="display:flex;justify-content:space-between;margin-top:8px;font-size:11.5px;color:var(--tau-ink-3)" class="tnum">
        <span>今天</span>
        <span>日均 ${avg} 张 · 峰值 ${peak} 张 · 共 ${total} 张</span>
        <span>+${days} 天</span>
      </div>
    `;
  }

  function render(state, api) {
    const ret = window.P1Data.RETENTION_DATA[state.retRange];
    const youngPct = pct(ret.young.pass, ret.young.fail);
    const maturePct = pct(ret.mature.pass, ret.mature.fail);
    const allPass = ret.young.pass + ret.mature.pass;
    const allFail = ret.young.fail + ret.mature.fail;
    const totalPct = pct(allPass, allFail);
    const targetPct = Math.round(state.desiredRetention * 100);
    const delta = (maturePct ?? 0) - targetPct;
    const leeches = state.cards
      .filter(c => c.lapses >= state.leechThreshold)
      .sort((a, b) => b.lapses - a.lapses);

    const rows = [
      {
        label: "幼年卡（间隔 < 21 天）",
        pass: ret.young.pass,
        fail: ret.young.fail,
        val: youngPct,
      },
      {
        label: "成熟卡（间隔 ≥ 21 天）",
        pass: ret.mature.pass,
        fail: ret.mature.fail,
        val: maturePct,
      },
      { label: "全部巩固评分", pass: allPass, fail: allFail, val: totalPct, bold: true },
    ];

    return api.desktopShell({
      badge: leeches.length,
      topSub: "基于真实巩固评分计算（剔除同轮学习步）· 帮助校准保留率与治理反复遗忘卡",
      topActions: `<button type="button" class="btn secondary sm" data-open-leech-settings>水蛭阈值（${state.leechThreshold} 次）</button>`,
      pills: "",
      body: `
        <div class="analytics-split">
          <div class="analytics-main">
            <div>
              <div class="sec-head">
                <h3>真实保留率（True Retention）</h3>
                <div class="seg">
                  <button type="button" class="${state.retRange === "7d" ? "on" : ""}" data-ret-range="7d">近 7 天</button>
                  <button type="button" class="${state.retRange === "30d" ? "on" : ""}" data-ret-range="30d">近 30 天</button>
                  <button type="button" class="${state.retRange === "all" ? "on" : ""}" data-ret-range="all">全部</button>
                </div>
              </div>
              <div style="display:flex;align-items:baseline;gap:10px;margin-bottom:12px">
                <span style="font-size:26px;font-weight:700" class="tnum">${maturePct}%</span>
                <span style="font-size:12.5px;color:var(--tau-ink-2)">成熟卡实际保留率 · 目标 <b class="tnum">${targetPct}%</b></span>
                <span class="chip ${delta >= -2 ? "ok" : "warn"}">${delta >= 0 ? `高于目标 +${delta}%` : `低于目标 ${delta}%`}</span>
              </div>
              <table class="ret-table">
                <thead>
                  <tr><th>阶段</th><th style="width:180px">对比目标（${targetPct}%）</th><th style="text-align:right">保留率</th><th style="text-align:right">通过 / 遗忘</th></tr>
                </thead>
                <tbody>
                  ${rows
                    .map(
                      r => `
                    <tr style="${r.bold ? "font-weight:600" : ""}">
                      <td>${r.label}</td>
                      <td>
                        <div class="ret-bar-track">
                          <div class="ret-bar-fill ${(r.val ?? 0) < targetPct - 3 ? "low" : ""}" style="width:${r.val ?? 0}%"></div>
                          <div class="ret-target-line" style="left:${targetPct}%" title="目标保留率 ${targetPct}%"></div>
                        </div>
                      </td>
                      <td style="text-align:right" class="tnum">${r.val != null ? `${r.val}%` : "样本不足"}</td>
                      <td style="text-align:right;color:var(--tau-ink-3)" class="tnum">${r.pass} / ${r.fail}</td>
                    </tr>
                  `
                    )
                    .join("")}
                </tbody>
              </table>
              <div style="margin-top:8px;font-size:11.5px;color:var(--tau-ink-3)">
                说明：仅统计跨天巩固评分（前次间隔 ≥ 1 天），不计入同轮学习步与练习模式，确保数字真实可信。
              </div>
            </div>

            <div>
              <div class="sec-head">
                <h3>未来负荷预测</h3>
                <div class="seg">
                  <button type="button" class="${state.forecastDays === 7 ? "on" : ""}" data-fdays="7">7 天</button>
                  <button type="button" class="${state.forecastDays === 30 ? "on" : ""}" data-fdays="30">30 天</button>
                  <button type="button" class="${state.forecastDays === 90 ? "on" : ""}" data-fdays="90">90 天</button>
                </div>
              </div>
              ${renderForecast(window.P1Data.FORECAST_90, state.forecastDays, -1)}
            </div>
          </div>

          <aside class="drawer-col">
            <div class="sec-head" style="margin-bottom:4px">
              <h3>易忘卡诊断（水蛭卡）</h3>
              <span class="chip warn tnum">${leeches.length} 张</span>
            </div>
            <div style="font-size:12px;color:var(--tau-ink-2);line-height:1.6">
              累计遗忘 ≥ <b>${state.leechThreshold}</b> 次的卡片会出现在这里。与其一遍遍硬背，更适合拆分考点、补图片或重写题干。
            </div>
            <div>
              ${leeches
                .map(c => {
                  const d = state.decks.find(x => x.id === c.deckId);
                  return `
                  <div class="leech-row" style="flex-direction:column;align-items:stretch;gap:6px">
                    <div class="trunc" style="font-weight:500;font-size:12.5px">${c.prompt}</div>
                    <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--tau-ink-3)">
                      <span>${d ? `${d.emoji} ${d.name}` : ""} · 稳定度 ${c.stability} 天</span>
                      <span style="color:var(--tau-danger);font-weight:600" class="tnum">遗忘 ${c.lapses} 次</span>
                    </div>
                    <div style="display:flex;gap:6px;justify-content:flex-end">
                      <button type="button" class="btn sm ghost" data-reschedule-card="${c.id}">改期</button>
                      <button type="button" class="btn sm secondary" data-edit-leech="${c.id}">拆分编辑</button>
                    </div>
                  </div>
                `;
                })
                .join("")}
            </div>
            <button type="button" class="btn soft" style="width:100%;justify-content:center;margin-top:auto" id="drillLeechesBtn" ${leeches.length === 0 ? "disabled" : ""}>
              用自定义练习专攻这 ${leeches.length} 张
            </button>
          </aside>
        </div>
      `,
    });
  }

  function bind(root, state, api) {
    root.querySelectorAll("[data-ret-range]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.retRange = btn.dataset.retRange;
        api.render();
      });
    });
    root.querySelectorAll("[data-fdays]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.forecastDays = Number(btn.dataset.fdays);
        api.render();
      });
    });
    root.querySelector("[data-open-leech-settings]")?.addEventListener("click", () => {
      api.openModal(
        `
        <div class="modal-head">
          <h2>水蛭卡检测规则（合并入复习计划设置）</h2>
          <button type="button" class="btn sm ghost" data-close-modal>✕</button>
        </div>
        <div class="modal-body">
          <div class="field-row">
            <div class="field-label">遗忘阈值</div>
            <div>
              <input class="input tnum" id="leechThreshInput" type="number" min="0" max="20" value="${state.leechThreshold}" style="width:110px" />
              <span style="font-size:11.5px;color:var(--tau-ink-3);margin-left:8px">次（填 0 关闭提醒）</span>
            </div>
          </div>
          <div class="field-row">
            <div class="field-label">触发动作</div>
            <div class="seg">
              <button type="button" class="${state.leechAction === "tag" ? "on" : ""}" data-la="tag">仅标记与提醒（推荐）</button>
              <button type="button" class="${state.leechAction === "suspend" ? "on" : ""}" data-la="suspend">标记并自动暂停</button>
            </div>
          </div>
          <div class="field-row">
            <div class="field-label">目标保留率</div>
            <div>
              <input type="range" id="retRangeSlider" min="75" max="97" value="${Math.round(state.desiredRetention * 100)}" style="width:180px;vertical-align:middle" />
              <b id="retRangeVal" class="tnum" style="margin-left:8px">${Math.round(state.desiredRetention * 100)}%</b>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn secondary" data-close-modal>取消</button>
          <button type="button" class="btn primary" id="saveLeechCfg">保存</button>
        </div>
      `,
        modal => {
          let nextAction = state.leechAction;
          modal.querySelectorAll("[data-la]").forEach(b => {
            b.addEventListener("click", () => {
              nextAction = b.dataset.la;
              modal.querySelectorAll("[data-la]").forEach(x => x.classList.toggle("on", x === b));
            });
          });
          const slider = modal.querySelector("#retRangeSlider");
          slider.addEventListener("input", () => {
            modal.querySelector("#retRangeVal").textContent = `${slider.value}%`;
          });
          modal.querySelector("#saveLeechCfg").addEventListener("click", () => {
            state.leechThreshold = Math.max(
              0,
              Math.min(20, Number(modal.querySelector("#leechThreshInput").value) || 8)
            );
            state.leechAction = nextAction;
            state.desiredRetention = Number(slider.value) / 100;
            api.closeModal();
            api.toast(`已更新水蛭阈值（${state.leechThreshold} 次）与目标保留率`);
            api.render();
          });
        }
      );
    });
    root.querySelectorAll("[data-edit-leech]").forEach(btn => {
      btn.addEventListener("click", () => api.toast("打开卡片编辑器重构该易忘卡"));
    });
    root.querySelectorAll("[data-reschedule-card]").forEach(btn => {
      btn.addEventListener("click", () =>
        api.openRescheduleModal(Number(btn.dataset.rescheduleCard))
      );
    });
    root.querySelector("#drillLeechesBtn")?.addEventListener("click", () => {
      state.customFilter.preset = "leech";
      state.customFilter.deckId = null;
      state.customFilter.tag = "";
      state.customFilter.practiceOnly = true;
      api.setScene("custom");
    });
  }

  return { render, bind };
})();

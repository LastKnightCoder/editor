// Scene 6: 移动端 P1 对齐（层级卡组折叠 + 自定义学习 BottomSheet + 统计页真实保留率/30天预测）
window.P1SceneMobile = (() => {
  function render(state, api) {
    const forecastSlice = window.P1Data.FORECAST_90.slice(0, state.mobileForecastDays);
    const maxF = Math.max(1, ...forecastSlice);
    const roots = state.decks.filter(d => d.parentId === null);
    const expanded = state.mobileTreeOpen;

    return `
      <div class="mobile-showcase">
        <!-- Phone 1: 层级卡组与自定义学习入口 -->
        <div class="phone">
          <div class="phone-bar">
            <span>‹ 闪卡</span>
            <div style="display:flex;gap:6px">
              <span class="chip">⚙</span>
              <span class="chip accent">＋</span>
            </div>
          </div>
          <div class="phone-body">
            <div class="m-card" style="background:var(--tau-accent);color:var(--tau-ink-inverse)">
              <div style="font-size:11.5px;opacity:0.85;font-weight:600">今日计划</div>
              <div style="font-size:32px;font-weight:800;line-height:1.15;margin-top:2px" class="tnum">42 <span style="font-size:13px;font-weight:600">张</span></div>
              <div style="font-size:11px;opacity:0.82;margin-top:2px">复习 24 · 新卡 18 · 含所有子卡组</div>
              <div style="display:flex;gap:8px;margin-top:12px">
                <button type="button" data-m-toast="开始今日计划复习" style="flex:1;padding:9px;border-radius:13px;background:#fff;color:var(--tau-accent);font-weight:800;font-size:13px">开始复习</button>
                <button type="button" data-m-toggle-sheet style="padding:9px 11px;border-radius:13px;background:rgba(255,255,255,0.2);color:#fff;font-weight:700;font-size:12px">自定义学习</button>
              </div>
            </div>

            <div style="font-size:11.5px;font-weight:700;color:var(--tau-ink-2);padding:4px 2px 0">层级卡组（点 ▸ 展开子组）</div>
            ${roots
              .map(root => {
                const agg = window.P1SceneHierarchy.aggregateDeck(state.decks, root.id);
                const children = state.decks.filter(d => d.parentId === root.id);
                const isOpen = Boolean(expanded[root.id]);
                return `
                <div class="m-card" style="padding:11px 12px">
                  <div style="display:flex;align-items:center;gap:9px">
                    ${children.length ? `<button type="button" data-m-expand="${root.id}" style="width:22px;height:22px;border-radius:7px;background:var(--tau-bg-page);font-size:11px;font-weight:700">${isOpen ? "▾" : "▸"}</button>` : `<span style="width:22px"></span>`}
                    <span class="deck-mark" style="background:${root.color}22;color:${root.color}">${root.emoji}</span>
                    <div style="flex:1;min-width:0">
                      <div class="trunc" style="font-weight:700;font-size:13.5px">${root.name}</div>
                      <div style="font-size:11px;color:var(--tau-ink-3)">${children.length ? `${children.length} 个子组 · ` : ""}共 ${agg.total} 张</div>
                    </div>
                    <span class="chip accent tnum" style="font-weight:700">${agg.due}</span>
                  </div>
                  ${
                    children.length && isOpen
                      ? `
                    <div style="margin-top:9px;padding-top:8px;border-top:1px dashed var(--tau-line-1);display:flex;flex-direction:column;gap:7px">
                      ${children
                        .map(ch => {
                          const ca = window.P1SceneHierarchy.aggregateDeck(state.decks, ch.id);
                          return `
                          <div style="display:flex;align-items:center;gap:8px;padding-left:18px">
                            <span class="deck-mark sm" style="background:${ch.color}22;color:${ch.color}">${ch.emoji}</span>
                            <span class="trunc" style="flex:1;font-size:12.5px;font-weight:600">${ch.name}</span>
                            <span style="font-size:11.5px;color:var(--tau-accent-text);font-weight:700" class="tnum">${ca.due} 张</span>
                          </div>
                        `;
                        })
                        .join("")}
                    </div>
                  `
                      : ""
                  }
                </div>
              `;
              })
              .join("")}
          </div>
        </div>

        <!-- Phone 2: 移动端自定义学习 BottomSheet & 复习 Bury / 改期 -->
        <div class="phone">
          <div class="phone-bar">
            <span>✕ 练习模式</span>
            <span class="chip info" style="font-size:10px">不改排期</span>
            <span>⋯</span>
          </div>
          <div class="phone-body" style="gap:8px">
            <div class="m-card" style="background:var(--tau-warn-soft);color:var(--tau-warn);padding:9px 12px;font-size:11.5px;font-weight:600">
              ⚠ 累计遗忘 9 次（水蛭卡）· 建议拆分考点
            </div>
            <div class="m-card" style="flex:1;display:flex;flex-direction:column">
              <span class="chip accent" style="align-self:flex-start">问答题</span>
              <div style="font-size:14.5px;font-weight:700;line-height:1.6;margin-top:10px">
                TLB Miss 时，硬件页表遍历与软件处理的核心差异？
              </div>
              <div style="margin-top:auto;padding-top:10px;border-top:1px dashed var(--tau-line-1);font-size:11.5px;color:var(--tau-ink-3);text-align:center">
                点右上角 ⋯ 支持「今日搁置」与「手动改期」
              </div>
            </div>
          </div>
          <div class="m-sheet">
            <div class="m-handle"></div>
            <div style="font-size:13.5px;font-weight:800;margin-bottom:8px">单卡调度与自定义学习</div>
            <div style="display:flex;flex-direction:column;gap:6px">
              <button type="button" data-m-toast="已搁置至明日 04:00（可撤销）" style="padding:10px 12px;border-radius:12px;background:var(--tau-bg-page);text-align:left;font-size:12.5px;font-weight:700">🌙 今日搁置（明日切点自动恢复）</button>
              <button type="button" data-m-reschedule style="padding:10px 12px;border-radius:12px;background:var(--tau-bg-page);text-align:left;font-size:12.5px;font-weight:700">📅 手动改期（如 3 天后 / 7 天后）</button>
              <button type="button" data-m-toast="已按「近期错题 · 练习模式」组建临时队列" style="padding:10px 12px;border-radius:12px;background:var(--tau-accent-soft);color:var(--tau-accent-text);text-align:left;font-size:12.5px;font-weight:700">⚡ 考前突击 / 错题练习（不改排期）</button>
            </div>
          </div>
        </div>

        <!-- Phone 3: 移动端统计页（真实保留率 + 30/90 天负荷预测） -->
        <div class="phone">
          <div class="phone-bar">
            <span>‹ 复习统计</span>
            <span class="chip ok">真实保留率</span>
          </div>
          <div class="phone-body">
            <div class="m-card">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span style="font-size:12px;font-weight:700;color:var(--tau-ink-2)">近 30 天真实保留率</span>
                <span class="chip ok" style="font-size:10px">目标 90%</span>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px">
                <div style="padding:10px;border-radius:13px;background:var(--tau-bg-page)">
                  <div style="font-size:11px;color:var(--tau-ink-3);font-weight:600">幼年卡 &lt;21d</div>
                  <div style="font-size:21px;font-weight:800;margin-top:2px" class="tnum">85%</div>
                </div>
                <div style="padding:10px;border-radius:13px;background:var(--tau-bg-page)">
                  <div style="font-size:11px;color:var(--tau-ink-3);font-weight:600">成熟卡 ≥21d</div>
                  <div style="font-size:21px;font-weight:800;color:var(--tau-ok);margin-top:2px" class="tnum">89%</div>
                </div>
              </div>
            </div>

            <div class="m-card">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                <span style="font-size:12px;font-weight:700;color:var(--tau-ink-2)">未来负荷预测</span>
                <div class="seg">
                  <button type="button" class="${state.mobileForecastDays === 7 ? "on" : ""}" data-m-fdays="7">7天</button>
                  <button type="button" class="${state.mobileForecastDays === 30 ? "on" : ""}" data-m-fdays="30">30天</button>
                  <button type="button" class="${state.mobileForecastDays === 90 ? "on" : ""}" data-m-fdays="90">90天</button>
                </div>
              </div>
              <div class="forecast-bars" style="height:82px">
                ${forecastSlice.map(v => `<div class="bar-col"><div class="bar" style="height:${Math.max(8, Math.round((v / maxF) * 100))}%"></div></div>`).join("")}
              </div>
            </div>

            <div class="m-card">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span style="font-size:12px;font-weight:700;color:var(--tau-ink-2)">易忘卡诊断（水蛭）</span>
                <span class="chip warn">3 张</span>
              </div>
              <div style="font-size:12px;color:var(--tau-ink-2);margin-top:6px;line-height:1.55">
                红黑树树高推导（忘 11 次）· TLB Miss 页表遍历（忘 9 次）· 自旋锁单核限制（忘 8 次）
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function bind(root, state, api) {
    root.querySelectorAll("[data-m-expand]").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.mExpand);
        state.mobileTreeOpen[id] = !state.mobileTreeOpen[id];
        api.render();
      });
    });
    root.querySelectorAll("[data-m-fdays]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.mobileForecastDays = Number(btn.dataset.mFdays);
        api.render();
      });
    });
    root.querySelectorAll("[data-m-toast]").forEach(btn => {
      btn.addEventListener("click", () => api.toast(btn.dataset.mToast));
    });
    root.querySelector("[data-m-toggle-sheet]")?.addEventListener("click", () => {
      api.toast("移动端自定义学习以 BottomSheet 形式展开，复用同一筛选规则");
    });
    root.querySelector("[data-m-reschedule]")?.addEventListener("click", () => {
      api.openRescheduleModal(101);
    });
  }

  return { render, bind };
})();

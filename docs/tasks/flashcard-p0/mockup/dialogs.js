window.FC = window.FC || {};

(function (FC) {
  function renderScheduleModal(state, modal) {
    const scope = modal.scope || "global";
    const deck = scope === "global" ? null : state.decks.find(d => d.id === Number(scope));
    const draft = modal.draft;
    const isInherited = deck && !modal.overrideOn;
    const effective = isInherited ? state.schedule : draft;
    const sampleNew = FC.estimateIntervals({ status: "new", stability: null }, effective);
    const sampleRev = FC.estimateIntervals({ status: "review", stability: 10 }, effective);

    return `
      <div class="modal-mask" data-act="close-modal">
        <div class="modal" style="max-width:620px" data-stop="1">
          <div class="modal-head">
            <div>
              <h3>调度与 FSRS-6 设置</h3>
              <p>控制每日复习预算、同轮学习步与目标记忆保留率（跨端同步生效）</p>
            </div>
            <button type="button" class="icon-btn sm" data-act="close-modal">✕</button>
          </div>
          <div class="modal-body">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:16px">
              <div class="segmented">
                <button type="button" class="${scope === "global" ? "on" : ""}" data-act="sched-scope" data-val="global">全局默认</button>
                ${state.decks
                  .slice(0, 3)
                  .map(
                    d => `
                  <button type="button" class="${String(scope) === String(d.id) ? "on" : ""}" data-act="sched-scope" data-val="${d.id}">
                    ${d.emoji} ${FC.esc(d.name)}
                  </button>
                `
                  )
                  .join("")}
              </div>
              ${
                deck
                  ? `
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--tau-ink-2);cursor:pointer">
                  <input type="checkbox" ${modal.overrideOn ? "checked" : ""} data-change="sched-override" />
                  独立覆写此卡组
                </label>
              `
                  : ""
              }
            </div>

            <div style="${isInherited ? "opacity:0.55;pointer-events:none" : ""}">
              <div class="form-sec">
                <h4>1. 每日限额与学习日</h4>
                <div class="form-grid">
                  <div class="field">
                    <label><span>每日新卡上限</span><b class="tnum">${effective.dailyNew} 张/天</b></label>
                    <input type="number" class="input tnum" min="0" max="500" value="${effective.dailyNew}" data-sched="dailyNew" />
                    <div class="field-hint">超出部分自动留在新卡池，不一次压垮今日队列</div>
                  </div>
                  <div class="field">
                    <label><span>每日复习上限</span><b class="tnum">${effective.dailyReview} 张/天</b></label>
                    <input type="number" class="input tnum" min="10" max="1000" value="${effective.dailyReview}" data-sched="dailyReview" />
                    <div class="field-hint">到期旧卡优先进入队列</div>
                  </div>
                  <div class="field">
                    <label><span>新旧卡排布顺序</span></label>
                    <select class="select" data-sched="order">
                      <option value="review-first" ${effective.order === "review-first" ? "selected" : ""}>先复习旧卡，再学新卡</option>
                      <option value="mix" ${effective.order === "mix" ? "selected" : ""}>新旧穿插混排</option>
                      <option value="new-first" ${effective.order === "new-first" ? "selected" : ""}>先学新卡，再复习旧卡</option>
                    </select>
                  </div>
                  <div class="field">
                    <label><span>学习日切点</span><span class="mono">${effective.dayCutoff}</span></label>
                    <select class="select" data-sched="dayCutoff">
                      <option value="00:00" ${effective.dayCutoff === "00:00" ? "selected" : ""}>00:00（自然日）</option>
                      <option value="04:00" ${effective.dayCutoff === "04:00" ? "selected" : ""}>04:00（推荐 · 熬夜不算次日）</option>
                      <option value="05:00" ${effective.dayCutoff === "05:00" ? "selected" : ""}>05:00</option>
                    </select>
                    <div class="field-hint">跨切点整批释放次日到期卡，不必等满精确 24 小时</div>
                  </div>
                </div>
              </div>

              <div class="form-sec">
                <h4>2. 学习步骤（同轮错题重考）</h4>
                <div class="form-grid">
                  <div class="field">
                    <label><span>新卡学习步</span><span class="mono">${FC.esc(effective.learningSteps)}</span></label>
                    <input type="text" class="input mono" value="${FC.esc(effective.learningSteps)}" data-sched="learningSteps" />
                    <div class="field-hint">逗号分隔，如 1m, 10m；完成全部步骤后毕业进入 FSRS</div>
                  </div>
                  <div class="field">
                    <label><span>遗忘重学步（Again）</span><span class="mono">${FC.esc(effective.relearnSteps)}</span></label>
                    <input type="text" class="input mono" value="${FC.esc(effective.relearnSteps)}" data-sched="relearnSteps" />
                    <div class="field-hint">老卡点「忘记」后在当前轮次稍后重考，答对再回归长间隔</div>
                  </div>
                </div>
              </div>

              <div class="form-sec" style="margin-bottom:0">
                <h4>3. FSRS-6 记忆算法</h4>
                <div class="field">
                  <label>
                    <span>期望保留率（Desired Retention）</span>
                    <span class="tnum"><b style="color:var(--tau-accent-text)">${Math.round(effective.retention * 100)}%</b> · ${FC.workloadDeltaText(effective.retention)}</span>
                  </label>
                  <input type="range" min="0.75" max="0.97" step="0.01" value="${effective.retention}" data-sched="retention" style="width:100%;accent-color:var(--tau-accent)" />
                </div>
                <div class="fsrs-preview tnum">
                  <span>新卡首评记得 → <b>${sampleNew.good.label}</b>（忘记 → <b>${sampleNew.again.label}</b>）</span>
                  <span>稳定性 10 天旧卡记得 → <b>${sampleRev.good.label}</b></span>
                </div>
                <div class="form-grid" style="margin-top:12px">
                  <div class="field">
                    <label style="align-items:center;cursor:pointer">
                      <span>开启间隔微调（Fuzz）</span>
                      <input type="checkbox" ${effective.fuzz ? "checked" : ""} data-sched-chk="fuzz" />
                    </label>
                    <div class="field-hint">为 ≥ 3 天间隔加入小幅随机偏移，打散批量建卡造成的到期波峰</div>
                  </div>
                  <div class="field">
                    <label><span>最大间隔上限（天）</span><b class="tnum">${effective.maxInterval} 天</b></label>
                    <input type="number" class="input tnum" min="30" max="3650" value="${effective.maxInterval}" data-sched="maxInterval" />
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn secondary" data-act="close-modal">取消</button>
            <button type="button" class="btn primary" data-act="sched-save">保存设置</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderEditorModal(state, modal) {
    const card = modal.cardId ? state.cards.find(c => c.id === modal.cardId) : null;
    const d = modal.draft;
    return `
      <div class="modal-mask" data-act="close-modal">
        <div class="modal" style="max-width:880px" data-stop="1">
          <div class="modal-head">
            <div>
              <h3>${card ? "编辑闪卡" : "新建闪卡"}</h3>
              <p>题干、参考答案、选项与解析统一支持富文本（公式 / 代码块 / 插图 / 列表）</p>
            </div>
            <button type="button" class="icon-btn sm" data-act="close-modal">✕</button>
          </div>
          <div class="modal-body">
            <div class="editor-cols">
              <div style="display:flex;flex-direction:column;gap:14px;min-width:0">
                <div class="segmented" style="align-self:flex-start">
                  ${[
                    ["qa", "问答"],
                    ["cloze", "填空"],
                    ["single-choice", "单选"],
                    ["boolean", "判断"],
                  ]
                    .map(
                      ([k, lbl]) => `
                    <button type="button" class="${d.type === k ? "on" : ""}" data-act="ed-type" data-val="${k}">${lbl}</button>
                  `
                    )
                    .join("")}
                </div>

                <div class="field">
                  <label><span>题干</span><span style="color:var(--tau-ink-3)">${d.type === "cloze" ? "选中文本可标记填空，保留公式与代码块" : "富文本"}</span></label>
                  <div class="rt-box">
                    <div class="rt-area" contenteditable="true" data-ed-field="prompt">${d.promptHtml}</div>
                    <div class="rt-bar">
                      <button type="button" class="rt-tool" data-act="ed-insert" data-target="prompt" data-snip="bold"><b>B</b></button>
                      <button type="button" class="rt-tool mono" data-act="ed-insert" data-target="prompt" data-snip="code">&lt;/&gt;</button>
                      <button type="button" class="rt-tool" data-act="ed-insert" data-target="prompt" data-snip="math">∑ 公式</button>
                      <button type="button" class="rt-tool" data-act="ed-insert" data-target="prompt" data-snip="codeblock">代码块</button>
                      ${d.type === "cloze" ? `<button type="button" class="rt-tool em" style="margin-left:auto" data-act="ed-insert" data-target="prompt" data-snip="blank">+ 标记为空格</button>` : ""}
                    </div>
                  </div>
                </div>

                ${
                  d.type === "qa"
                    ? `
                  <div class="field">
                    <label><span>参考答案（已升级富文本）</span><span style="color:var(--tau-accent-text)">支持公式、代码与要点列表</span></label>
                    <div class="rt-box">
                      <div class="rt-area" contenteditable="true" data-ed-field="answer">${d.answerHtml}</div>
                      <div class="rt-bar">
                        <button type="button" class="rt-tool" data-act="ed-insert" data-target="answer" data-snip="bold"><b>B</b></button>
                        <button type="button" class="rt-tool" data-act="ed-insert" data-target="answer" data-snip="math">∑ 公式块</button>
                        <button type="button" class="rt-tool" data-act="ed-insert" data-target="answer" data-snip="codeblock">代码块</button>
                        <button type="button" class="rt-tool" data-act="ed-insert" data-target="answer" data-snip="list">• 列表</button>
                      </div>
                    </div>
                  </div>
                `
                    : d.type === "cloze"
                      ? `
                  <div class="field">
                    <label><span>空格设置</span><span style="color:var(--tau-ink-3)">支持备选答案与标点/拼写容错</span></label>
                    <div style="padding:10px 12px;border-radius:10px;background:var(--tau-bg-page);display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12px">
                      <span class="chip">1. 不可抢占（备选：非抢占 / No preemption）</span>
                      <span class="chip">2. 循环等待（备选：Circular wait）</span>
                    </div>
                  </div>
                `
                      : `
                  <div class="field">
                    <label><span>选项（支持行内公式与代码）</span></label>
                    <div style="display:flex;flex-direction:column;gap:6px">
                      <div style="display:flex;gap:8px;align-items:center"><span class="kbd" style="background:var(--tau-ok-soft);color:var(--tau-ok)">A ✓</span><input class="input" value="vruntime（虚拟运行时间）" /></div>
                      <div style="display:flex;gap:8px;align-items:center"><span class="kbd">B</span><input class="input" value="静态优先级 nice 值" /></div>
                    </div>
                  </div>
                `
                }

                <div class="field">
                  <label><span>解析（已升级富文本 · 翻面后展示）</span></label>
                  <div class="rt-box">
                    <div class="rt-area" style="min-height:60px" contenteditable="true" data-ed-field="explanation">${d.explanationHtml}</div>
                    <div class="rt-bar">
                      <button type="button" class="rt-tool" data-act="ed-insert" data-target="explanation" data-snip="math">∑ 公式</button>
                      <button type="button" class="rt-tool" data-act="ed-insert" data-target="explanation" data-snip="codeblock">代码块</button>
                    </div>
                  </div>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:14px">
                <div class="field">
                  <label><span>所属卡组</span></label>
                  <select class="select" data-ed-select="deckId">
                    ${state.decks.map(dk => `<option value="${dk.id}" ${d.deckId === dk.id ? "selected" : ""}>${dk.emoji} ${FC.esc(dk.name)}</option>`).join("")}
                  </select>
                </div>
                <div class="field">
                  <label><span>难度</span></label>
                  <div class="segmented" style="width:100%">
                    ${[
                      ["foundation", "基础"],
                      ["standard", "常规"],
                      ["advanced", "进阶"],
                    ]
                      .map(
                        ([k, lbl]) => `
                      <button type="button" style="flex:1;justify-content:center" class="${d.difficulty === k ? "on" : ""}" data-act="ed-diff" data-val="${k}">${lbl}</button>
                    `
                      )
                      .join("")}
                  </div>
                </div>
                <div class="field">
                  <label><span>标签</span></label>
                  <div style="display:flex;flex-wrap:wrap;gap:5px">
                    ${d.tags.map(t => `<span class="tag-mini">#${FC.esc(t)}</span>`).join("")}
                  </div>
                </div>
                ${
                  card
                    ? `
                  <div class="field" style="padding:11px 12px;border-radius:10px;background:var(--tau-bg-page)">
                    <label style="margin-bottom:8px"><b>FSRS 记忆状态</b></label>
                    <div style="display:grid;grid-template-columns:auto 1fr;gap:5px 12px;font-size:12px;color:var(--tau-ink-2)" class="tnum">
                      <span>状态</span><span style="text-align:right">${FC.STATUS_META[card.status].label}</span>
                      <span>稳定性 S</span><span style="text-align:right">${card.stability == null ? "—" : card.stability + " 天"}</span>
                      <span>难度 D</span><span style="text-align:right">${card.difficultyScore == null ? "—" : card.difficultyScore + " / 10"}</span>
                      <span>复习 / 遗忘</span><span style="text-align:right">${card.reviews} 次 / 忘 ${card.lapses} 次</span>
                    </div>
                  </div>
                `
                    : ""
                }
              </div>
            </div>
          </div>
          <div class="modal-foot">
            ${card ? `<button type="button" class="btn sm ghost" style="margin-right:auto" data-act="ed-reset-progress">↺ 重置记忆进度</button>` : ""}
            <button type="button" class="btn secondary" data-act="close-modal">取消</button>
            <button type="button" class="btn primary" data-act="ed-save">保存</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderBatchDialog(state, modal) {
    if (modal.kind === "batch-move") {
      return `
        <div class="modal-mask" data-act="close-modal">
          <div class="modal" style="max-width:380px" data-stop="1">
            <div class="modal-head"><h3>移动 ${state.selectedIds.size} 张闪卡到…</h3><button type="button" class="icon-btn sm" data-act="close-modal">✕</button></div>
            <div class="modal-body" style="display:flex;flex-direction:column;gap:6px">
              ${state.decks
                .map(
                  d => `
                <button type="button" class="m-sheet-item" data-act="do-batch-move" data-deck="${d.id}">
                  <span class="deck-mark sm ${d.tone}">${d.emoji}</span>
                  <span>${FC.esc(d.name)}</span>
                </button>
              `
                )
                .join("")}
            </div>
          </div>
        </div>
      `;
    }
    const selCards = state.cards.filter(c => state.selectedIds.has(c.id));
    const tagPool = [...new Set([...state.cards.flatMap(c => c.tags), "考前必看"])];
    return `
      <div class="modal-mask" data-act="close-modal">
        <div class="modal" style="max-width:400px" data-stop="1">
          <div class="modal-head">
            <div><h3>批量管理标签（${selCards.length} 张）</h3><p>三态勾选：✓ 全有 · − 部分已有 · 空 无</p></div>
            <button type="button" class="icon-btn sm" data-act="close-modal">✕</button>
          </div>
          <div class="modal-body" style="display:flex;flex-direction:column;gap:6px">
            ${tagPool
              .map(t => {
                const has = selCards.filter(c => c.tags.includes(t)).length;
                const st = has === 0 ? "none" : has === selCards.length ? "all" : "some";
                return `
                <button type="button" class="m-sheet-item" data-act="do-batch-tag" data-tag="${FC.esc(t)}">
                  <span class="chk ${st === "all" ? "on" : st === "some" ? "ind" : ""}">${st === "all" ? "✓" : st === "some" ? "−" : ""}</span>
                  <span>#${FC.esc(t)}</span>
                  <span style="margin-left:auto;font-size:11.5px;color:var(--tau-ink-3)" class="tnum">${has}/${selCards.length}</span>
                </button>
              `;
              })
              .join("")}
          </div>
          <div class="modal-foot"><button type="button" class="btn primary" data-act="close-modal">完成</button></div>
        </div>
      </div>
    `;
  }

  FC.renderModal = function (state) {
    if (!state.modal) return "";
    if (state.modal.kind === "schedule") return renderScheduleModal(state, state.modal);
    if (state.modal.kind === "editor") return renderEditorModal(state, state.modal);
    return renderBatchDialog(state, state.modal);
  };
})(window.FC);

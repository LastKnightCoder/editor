window.FC = window.FC || {};

(function (FC) {
  function renderMobileReviewPhone(state) {
    const m = state.mobile;
    const cardId = m.queue[m.revIndex];
    const card = cardId ? state.cards.find(c => c.id === cardId) : null;
    const remain = Math.max(0, m.queue.length - m.revIndex);
    const cfg = FC.getEffectiveSchedule(state, card ? card.deckId : null);
    const est = card ? FC.estimateIntervals(card, cfg) : null;

    return `
      <div class="phone-wrap">
        <div class="phone-cap">
          <span>移动端 · 复习页对齐</span>
          <span style="color:var(--tau-accent-text)">Undo · 暂停/编辑 · 右滑=记得 · 出处</span>
        </div>
        <div class="phone">
          <div class="phone-notch"><i></i></div>
          <div class="m-top">
            <button type="button" class="m-circle" title="结束复习" data-act="m-reset">✕</button>
            <div style="text-align:center">
              <div style="font-size:12.5px;font-weight:700">操作系统 · ${Math.min(m.revIndex + 1, m.queue.length)} / ${m.queue.length}</div>
              <div class="tnum" style="font-size:10.5px;color:var(--tau-ink-3)">同轮重考已开启 · 剩余 ${remain} 张</div>
            </div>
            <div style="display:flex;gap:6px">
              <button type="button" class="m-circle" data-act="m-undo" ${m.history.length ? "" : "disabled"} title="撤销上一次评分">↶</button>
              <button type="button" class="m-circle" data-act="m-open-rev-menu" ${card ? "" : "disabled"} title="更多操作">⋯</button>
            </div>
          </div>

          <div style="padding:0 18px 6px">
            <div style="height:5px;border-radius:999px;background:var(--tau-bg-track);overflow:hidden">
              <div style="height:100%;width:${m.queue.length ? Math.round((Math.min(m.revIndex, m.queue.length) / m.queue.length) * 100) : 100}%;background:var(--tau-accent);transition:width 200ms"></div>
            </div>
          </div>

          <div class="m-card-wrap">
            ${remain >= 2 ? `<div class="m-card-stack2"></div>` : ""}
            ${remain >= 1 ? `<div class="m-card-stack1"></div>` : ""}
            <div class="m-card">
              <div class="m-stripe"></div>
              ${
                !card
                  ? `
                <div style="margin:auto;text-align:center;padding:24px 10px">
                  <div style="font-size:38px">🎉</div>
                  <div style="font-size:17px;font-weight:700;margin-top:8px">本批复习完成</div>
                  <p style="font-size:12px;color:var(--tau-ink-2);margin:6px 0 18px">已评 ${m.history.length} 次，可点右上角 ↶ 撤销最后一张</p>
                  <button type="button" class="btn primary" data-act="m-reset">再来一轮示例</button>
                </div>
              `
                  : `
                <div class="m-scroll">
                  <div style="display:flex;align-items:center;gap:6px;margin-bottom:10px">
                    <span class="type-chip">${FC.TYPE_LABEL[card.type]}</span>
                    <span class="status-dot"><i class="${FC.STATUS_META[card.status].cls}"></i>${FC.STATUS_META[card.status].label}</span>
                    ${m.relearned && m.relearned[card.id] ? `<span class="relearn-pill">↻ 重考</span>` : ""}
                  </div>
                  <div style="font-size:15.5px;line-height:1.7;font-weight:550">
                    ${card.type === "cloze" ? `<p>${FC.esc(card.promptText)}</p>` : card.promptHtml}
                  </div>
                  ${
                    m.flipped
                      ? `
                    <div style="margin-top:14px;padding-top:12px;border-top:1px dashed var(--tau-line-1)">
                      <div style="font-size:11px;color:var(--tau-ink-3);margin-bottom:4px">参考答案</div>
                      <div style="font-size:13.5px;line-height:1.65">${card.answerHtml || (card.blanks ? card.blanks.map(b => "<b>" + FC.esc(b.answer) + "</b>").join(" · ") : "vruntime（虚拟运行时间）")}</div>
                      ${card.explanationHtml ? `<div style="margin-top:10px;font-size:12.5px;color:var(--tau-ink-2)">${card.explanationHtml}</div>` : ""}
                      ${
                        card.citation
                          ? `
                        <div style="margin-top:12px">
                          <button type="button" class="cite-pill" data-act="m-cite" data-label="${FC.esc(card.citation.label)}">
                            📄 ${FC.esc(card.citation.label)} ↗
                          </button>
                        </div>
                      `
                          : ""
                      }
                    </div>
                  `
                      : `
                    <div style="margin-top:24px;padding:12px;border-radius:12px;background:var(--tau-bg-page);font-size:12px;color:var(--tau-ink-3);text-align:center">
                      先在心里作答，点击下方按钮翻面查看答案与出处
                    </div>
                  `
                  }
                </div>
              `
              }
            </div>
          </div>

          ${
            card
              ? m.flipped
                ? `
            <div style="padding:0 18px 8px;display:flex;justify-content:space-between;align-items:center;font-size:11px;font-weight:650">
              <button type="button" style="color:var(--tau-danger)" data-act="m-rate" data-rating="again">← 左滑：忘记（重考）</button>
              <button type="button" style="color:var(--tau-ok)" data-act="m-rate" data-rating="good">右滑：记得 Good →</button>
            </div>
            <div class="m-rates">
              <button type="button" class="m-rate" style="background:var(--tau-danger)" data-act="m-rate" data-rating="again"><b>忘记</b><small>${FC.esc(est.again.label.replace(" · 本轮重考", " 重考"))}</small></button>
              <button type="button" class="m-rate" style="background:var(--tau-warn)" data-act="m-rate" data-rating="hard"><b>模糊</b><small>${FC.esc(est.hard.label.replace(" · 本轮重考", ""))}</small></button>
              <button type="button" class="m-rate" style="background:var(--tau-ok)" data-act="m-rate" data-rating="good"><b>记得</b><small>${FC.esc(est.good.label)}</small></button>
              <button type="button" class="m-rate" style="background:var(--tau-info)" data-act="m-rate" data-rating="easy"><b>轻松</b><small>${FC.esc(est.easy.label)}</small></button>
            </div>
          `
                : `
            <div style="padding:4px 18px 18px">
              <button type="button" class="btn primary" style="width:100%;height:44px;border-radius:15px;font-size:14px" data-act="m-flip">显示答案</button>
            </div>
          `
              : ""
          }

          ${
            m.sheet === "rev-menu" && card
              ? `
            <div class="m-sheet-mask" data-act="m-close-sheet">
              <div class="m-sheet" data-stop="1">
                <div style="font-size:12px;color:var(--tau-ink-3);padding:4px 12px 8px">当前卡片操作（对齐桌面）</div>
                <button type="button" class="m-sheet-item" data-act="m-rev-edit">✎ 编辑这张卡片</button>
                <button type="button" class="m-sheet-item" data-act="m-rev-suspend">⏸ 暂停这张卡片（不再复习）</button>
                <button type="button" class="m-sheet-item" data-act="m-rev-skip">⏭ 跳过到本批队尾</button>
                <button type="button" class="m-sheet-item" style="justify-content:center;color:var(--tau-ink-2);margin-top:4px" data-act="m-close-sheet">取消</button>
              </div>
            </div>
          `
              : ""
          }
        </div>
      </div>
    `;
  }

  function renderMobileDeckPhone(state) {
    const m = state.mobile;
    const osCards = state.cards.filter(c => c.deckId === 1);
    const counts = {
      all: osCards.length,
      new: osCards.filter(c => c.status === "new").length,
      learning: osCards.filter(c => c.status === "learning").length,
      review: osCards.filter(c => c.status === "review").length,
      suspended: osCards.filter(c => c.status === "suspended").length,
    };
    const filtered =
      m.deckStatus === "all" ? osCards : osCards.filter(c => c.status === m.deckStatus);
    const menuCard = m.deckCardMenuId ? state.cards.find(c => c.id === m.deckCardMenuId) : null;

    return `
      <div class="phone-wrap">
        <div class="phone-cap">
          <span>移动端 · 卡组页对齐</span>
          <span style="color:var(--tau-accent-text)">已暂停筛选 · 单卡暂停/恢复</span>
        </div>
        <div class="phone">
          <div class="phone-notch"><i></i></div>
          <div class="m-top">
            <span class="m-circle">‹</span>
            <span style="font-size:15px;font-weight:700">⚙️ 操作系统</span>
            <span class="m-circle">＋</span>
          </div>

          <div style="padding:4px 16px 8px;display:flex;gap:6px;overflow-x:auto;flex-shrink:0">
            ${[
              ["all", "全部"],
              ["new", "新卡"],
              ["learning", "学习中"],
              ["review", "巩固"],
              ["suspended", "已暂停"],
            ]
              .map(
                ([k, lbl]) => `
              <button type="button" data-act="m-deck-filter" data-val="${k}"
                style="flex:none;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:650;background:${m.deckStatus === k ? "var(--tau-ink-1)" : "var(--tau-bg-surface)"};color:${m.deckStatus === k ? "var(--tau-ink-inverse)" : "var(--tau-ink-2)"};box-shadow:var(--tau-shadow-card)">
                ${lbl} ${counts[k]}
              </button>
            `
              )
              .join("")}
          </div>

          <div style="flex:1;min-height:0;overflow-y:auto;padding:4px 16px 18px;display:flex;flex-direction:column;gap:9px">
            ${filtered
              .map(
                c => `
              <div style="background:var(--tau-bg-surface);border-radius:18px;padding:13px 14px;box-shadow:var(--tau-shadow-card);opacity:${c.status === "suspended" ? "0.68" : "1"}">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                  <span class="type-chip">${FC.TYPE_LABEL[c.type]}</span>
                  <span class="status-dot"><i class="${FC.STATUS_META[c.status].cls}"></i>${FC.STATUS_META[c.status].label} · ${FC.esc(c.dueLabel)}</span>
                </div>
                <div style="font-size:13.5px;font-weight:600;line-height:1.5;margin-bottom:8px">${FC.esc(c.promptText)}</div>
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <span style="font-size:11px;color:var(--tau-ink-3)">${c.tags.map(t => "#" + t).join(" ")}</span>
                  <button type="button" class="btn sm ghost" data-act="m-open-card-menu" data-id="${c.id}">⋯</button>
                </div>
              </div>
            `
              )
              .join("")}
          </div>

          ${
            m.sheet === "card-menu" && menuCard
              ? `
            <div class="m-sheet-mask" data-act="m-close-sheet">
              <div class="m-sheet" data-stop="1">
                <div class="trunc" style="font-size:12px;color:var(--tau-ink-3);padding:4px 12px 8px">${FC.esc(menuCard.promptText)}</div>
                <button type="button" class="m-sheet-item" data-act="m-toggle-suspend-card" data-id="${menuCard.id}">
                  ${menuCard.status === "suspended" ? "▶ 恢复复习（保留原记忆稳定性）" : "⏸ 暂停复习（移出到期队列）"}
                </button>
                <button type="button" class="m-sheet-item" data-act="open-editor" data-id="${menuCard.id}">✎ 编辑卡片</button>
                <button type="button" class="m-sheet-item" style="justify-content:center;color:var(--tau-ink-2);margin-top:4px" data-act="m-close-sheet">取消</button>
              </div>
            </div>
          `
              : ""
          }
        </div>
      </div>
    `;
  }

  FC.renderMobileScene = function (state) {
    return `
      <div class="mobile-stage">
        ${renderMobileReviewPhone(state)}
        ${renderMobileDeckPhone(state)}
      </div>
    `;
  };
})(window.FC);

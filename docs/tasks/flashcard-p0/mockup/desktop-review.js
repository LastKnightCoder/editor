window.FC = window.FC || {};

(function (FC) {
  FC.createReviewSession = function (state, deckId, presetQueue) {
    let ids = presetQueue;
    if (!ids) {
      const pool = state.cards.filter(
        c => c.status !== "suspended" && c.due === "now" && (!deckId || c.deckId === deckId)
      );
      ids = pool.map(c => c.id);
    }
    const items = ids
      .map(id => state.cards.find(c => c.id === id))
      .filter(Boolean)
      .map(c => ({
        cardId: c.id,
        bucket: c.status === "new" ? "new" : c.status === "learning" ? "learning" : "review",
        relearnCount: 0,
        stepIndex: 0,
      }));
    return {
      deckId: deckId || null,
      queue: items,
      index: 0,
      revealed: false,
      choicePick: null,
      boolPick: null,
      qaInput: "",
      clozeInputs: {},
      clozeRevealed: {},
      hintOpen: false,
      refDrawerOpen: false,
      history: [],
      dist: { again: 0, hard: 0, good: 0, easy: 0 },
    };
  };

  function renderRichCloze(card, rev, state) {
    const mode = state.clozeMode;
    const blanksById = Object.fromEntries((card.blanks || []).map(b => [b.id, b]));
    return (card.promptRichParts || [])
      .map(block => {
        if (block.kind === "code") return `<pre class="code-block">${FC.esc(block.text)}</pre>`;
        if (block.kind === "math") return `<div class="math-block">${FC.esc(block.text)}</div>`;
        if (block.kind === "ul") {
          return `<ul>${block.items.map(it => `<li>${it}</li>`).join("")}</ul>`;
        }
        const inner = (block.parts || [])
          .map(p => {
            if (typeof p === "string") return p;
            const b = blanksById[p.blank];
            if (!b) return "";
            const val = rev.clozeInputs[b.id] || "";
            if (mode === "reveal" && !rev.revealed) {
              const shown = Boolean(rev.clozeRevealed[b.id]);
              return `<button type="button" class="cloze-tap ${shown ? "shown" : ""}" data-act="rev-tap-blank" data-bid="${b.id}">
            ${shown ? FC.esc(b.answer) : `[ ${FC.esc(b.hint || "点击揭晓")} ]`}
          </button>`;
            }
            if (!rev.revealed) {
              return `<input type="text" class="cloze-in" data-input="cloze" data-bid="${b.id}"
            placeholder="${FC.esc(b.hint || "输入答案")}" value="${FC.esc(val)}"
            style="width:${Math.max(6, b.answer.length + 3)}em" />`;
            }
            if (mode === "reveal") {
              return `<span class="cloze-res ok">${FC.esc(b.answer)}</span>`;
            }
            const verdict = FC.judgeCloze(val, b.answer, b.alts, state.fuzzyCloze);
            if (verdict === "exact") {
              return `<span class="cloze-res ok">✓ ${FC.esc(val.trim())}</span>`;
            }
            if (verdict === "fuzzy") {
              return `<span class="cloze-res fuzzy" title="标准答案：${FC.esc(b.answer)}">≈ ${FC.esc(val.trim())} <small style="font-weight:500">(已容错 · ${FC.esc(b.answer)})</small></span>`;
            }
            return `${val.trim() ? `<span class="cloze-res bad">${FC.esc(val.trim())}</span>` : ""}<span class="cloze-res ok">${FC.esc(b.answer)}</span>`;
          })
          .join("");
        return `<p>${inner}</p>`;
      })
      .join("");
  }

  function evaluateCorrect(card, rev, state) {
    if (card.type === "single-choice") {
      const opt = (card.options || []).find(o => o.id === rev.choicePick);
      return opt ? opt.ok : null;
    }
    if (card.type === "boolean") {
      return rev.boolPick === null ? null : rev.boolPick === card.boolAnswer;
    }
    if (card.type === "cloze") {
      if (state.clozeMode === "reveal") return null;
      return (card.blanks || []).every(
        b => FC.judgeCloze(rev.clozeInputs[b.id], b.answer, b.alts, state.fuzzyCloze) !== "wrong"
      );
    }
    return null;
  }

  FC.renderDesktopReview = function (state) {
    const rev = state.review;
    const item = rev.queue[rev.index];
    const card = item ? state.cards.find(c => c.id === item.cardId) : null;
    const deck = card ? state.decks.find(d => d.id === card.deckId) : null;
    const scopeDeck = rev.deckId ? state.decks.find(d => d.id === rev.deckId) : null;

    const remain = rev.queue.slice(rev.index);
    const nNew = remain.filter(x => x.bucket === "new").length;
    const nLearn = remain.filter(x => x.bucket === "learning").length;
    const nRev = remain.filter(x => x.bucket === "review").length;
    const totalDone = rev.history.length;
    const pct =
      remain.length === 0
        ? 100
        : Math.round((totalDone / Math.max(1, totalDone + remain.length)) * 100);

    const cfg = FC.getEffectiveSchedule(state, card ? card.deckId : rev.deckId);
    const est = card
      ? FC.estimateIntervals(
          { ...card, inLearning: item.bucket === "learning", stepIndex: item.stepIndex },
          cfg
        )
      : null;
    const correct = card && rev.revealed ? evaluateCorrect(card, rev, state) : null;
    const rec = correct === true ? "good" : correct === false ? "again" : null;

    return `
      <div class="win">
        ${FC.renderSidebar(state, true)}
        <div class="paper">
          <div class="progress-top"><i style="width:${pct}%"></i></div>
          <div class="rev-top">
            <button type="button" class="btn sm ghost" data-act="rev-exit">✕ 结束</button>
            <span style="font-size:12.5px;color:var(--tau-ink-2);display:inline-flex;align-items:center;gap:6px">
              ${scopeDeck ? `<span class="deck-mark sm ${scopeDeck.tone}">${scopeDeck.emoji}</span>${FC.esc(scopeDeck.name)}` : "📚 全部卡组"}
            </span>
            ${
              card && card.type === "cloze"
                ? `
              <div class="segmented" style="margin-left:8px">
                <button type="button" class="${state.clozeMode === "type" ? "on" : ""}" data-act="set-cloze-mode" data-val="type">打字作答</button>
                <button type="button" class="${state.clozeMode === "reveal" ? "on" : ""}" data-act="set-cloze-mode" data-val="reveal">点击揭晓</button>
              </div>
              ${
                state.clozeMode === "type"
                  ? `
                <button type="button" class="btn sm ${state.fuzzyCloze ? "soft" : "ghost"}" data-act="toggle-fuzzy" title="忽略标点与 1 字拼写小错">
                  ${state.fuzzyCloze ? "✓ 宽松判分" : "严格判分"}
                </button>
              `
                  : ""
              }
            `
                : ""
            }
            <span style="flex:1"></span>
            <div class="queue-trio" title="本轮剩余队列：新卡 / 学习与重考 / 到期巩固">
              <span class="qt-new ${item && item.bucket === "new" ? "qt-active" : ""}">新 ${nNew}</span>
              <span class="qt-learn ${item && item.bucket === "learning" ? "qt-active" : ""}">学 ${nLearn}</span>
              <span class="qt-rev ${item && item.bucket === "review" ? "qt-active" : ""}">复 ${nRev}</span>
            </div>
            <button type="button" class="btn sm ghost" data-act="rev-undo" ${rev.history.length ? "" : "disabled"} title="撤销上一次评分（⌘Z）">↶ 撤销</button>
            <span class="tnum" style="font-size:12px;color:var(--tau-ink-2)">已评 <b>${totalDone}</b></span>
          </div>

          <div class="paper-body">
            <div class="rev-stage">
              <div class="rev-col">
                ${
                  !card
                    ? `
                  <div style="text-align:center;padding:42px 0">
                    <div style="font-size:38px;margin-bottom:10px">🎉</div>
                    <h3 style="margin:0;font-size:20px">本轮复习已完成</h3>
                    <p style="color:var(--tau-ink-2);margin:8px 0 18px" class="tnum">
                      共评分 ${totalDone} 次 · 忘记 ${rev.dist.again} · 模糊 ${rev.dist.hard} · 记得 ${rev.dist.good} · 轻松 ${rev.dist.easy}
                    </p>
                    <div style="display:flex;justify-content:center;gap:10px">
                      <button type="button" class="btn secondary" data-act="rev-undo" ${rev.history.length ? "" : "disabled"}>↶ 撤销最后一张</button>
                      <button type="button" class="btn primary" data-act="rev-exit">返回总览</button>
                    </div>
                  </div>
                `
                    : `
                  <div class="card-meta">
                    ${deck ? `<span style="display:inline-flex;align-items:center;gap:5px;color:var(--tau-ink-2)"><span class="deck-mark sm ${deck.tone}">${deck.emoji}</span>${FC.esc(deck.name)}</span>` : ""}
                    <span class="type-chip">${FC.TYPE_LABEL[card.type]}</span>
                    <span class="status-dot"><i class="${FC.STATUS_META[card.status].cls}"></i>${FC.STATUS_META[card.status].label}</span>
                    ${item.relearnCount > 0 ? `<span class="relearn-pill">↻ 本轮重考 · 第 ${item.relearnCount + 1} 次</span>` : ""}
                    <span style="flex:1"></span>
                    <button type="button" class="icon-btn sm" data-act="open-editor" data-id="${card.id}" title="编辑卡片（E）">✎</button>
                    <button type="button" class="icon-btn sm" data-act="rev-suspend" title="暂停本卡（S）">⏸</button>
                    <button type="button" class="icon-btn sm" data-act="rev-skip" title="跳过到队尾">⏭</button>
                  </div>

                  <div class="prompt-rich">
                    ${card.type === "cloze" ? renderRichCloze(card, rev, state) : card.promptHtml}
                  </div>
                  ${card.detailHtml ? `<div style="margin-top:6px;font-size:13.5px;color:var(--tau-ink-2)">${card.detailHtml}</div>` : ""}

                  ${
                    card.hint && !rev.revealed
                      ? `
                    <div style="margin-top:10px;font-size:12.5px;color:var(--tau-ink-3)">
                      💡 ${rev.hintOpen ? FC.esc(card.hint) : `<button type="button" class="link-act" data-act="rev-hint">显示提示</button>`}
                    </div>
                  `
                      : ""
                  }

                  ${
                    card.type === "single-choice"
                      ? `
                    <div style="margin-top:18px;display:flex;flex-direction:column;gap:8px">
                      ${(card.options || [])
                        .map((opt, idx) => {
                          const chosen = rev.choicePick === opt.id;
                          let bg = "var(--tau-bg-surface)",
                            bd = "var(--tau-line-1)";
                          if (rev.revealed) {
                            if (opt.ok) {
                              bg = "var(--tau-ok-soft)";
                              bd = "var(--tau-ok)";
                            } else if (chosen) {
                              bg = "var(--tau-danger-soft)";
                              bd = "var(--tau-danger)";
                            }
                          } else if (chosen) {
                            bg = "var(--tau-bg-selected)";
                            bd = "var(--tau-accent)";
                          }
                          return `
                          <button type="button" data-act="rev-pick-opt" data-oid="${opt.id}" ${rev.revealed ? "disabled" : ""}
                            style="text-align:left;padding:11px 14px;border-radius:11px;border:1.5px solid ${bd};background:${bg};display:flex;gap:10px;align-items:flex-start;opacity:1">
                            <span class="kbd" style="margin-top:2px">${"ABCDEF"[idx]}</span>
                            <span style="flex:1">
                              <span style="display:block;font-size:14px;font-weight:500;color:var(--tau-ink-1)">${FC.esc(opt.label)}</span>
                              ${rev.revealed && opt.exp && (opt.ok || chosen) ? `<span style="display:block;margin-top:4px;font-size:12px;color:var(--tau-ink-2)">${FC.esc(opt.exp)}</span>` : ""}
                            </span>
                          </button>
                        `;
                        })
                        .join("")}
                    </div>
                  `
                      : ""
                  }

                  ${
                    card.type === "qa" && !rev.revealed
                      ? `
                    <div style="margin-top:14px">
                      <textarea class="textarea" rows="3" placeholder="在这里回忆作答（可选，留空可直接按 Space 显示答案）…" data-input="qa-answer">${FC.esc(rev.qaInput)}</textarea>
                    </div>
                  `
                      : ""
                  }

                  ${
                    rev.revealed
                      ? `
                    <div class="card-back">
                      ${
                        correct !== null || card.answerHtml
                          ? `
                        <div class="res-box ${correct === true ? "ok" : correct === false ? "bad" : ""}">
                          ${
                            correct !== null
                              ? `
                            <div style="font-size:13px;font-weight:650;margin-bottom:${card.answerHtml ? "6px" : "0"};color:${correct ? "var(--tau-ok)" : "var(--tau-danger)"}">
                              ${correct ? "✓ 回答正确" : "✕ 回答有误（建议选「忘记」进入本轮重考）"}
                            </div>
                          `
                              : ""
                          }
                          ${
                            card.answerHtml
                              ? `
                            <div style="font-size:11.5px;color:var(--tau-ink-3);margin-bottom:4px">参考答案（富文本）</div>
                            <div style="font-size:14.5px;color:var(--tau-ink-1)">${card.answerHtml}</div>
                          `
                              : ""
                          }
                        </div>
                      `
                          : ""
                      }
                      ${card.explanationHtml ? `<div class="back-row"><h4>解析</h4><div>${card.explanationHtml}</div></div>` : ""}
                      ${
                        card.citation
                          ? `
                        <div class="back-row">
                          <h4>出处</h4>
                          <div>
                            <button type="button" class="cite-pill" data-act="rev-cite" data-label="${FC.esc(card.citation.label)}">
                              📄 ${FC.esc(card.citation.label)} ↗
                            </button>
                          </div>
                        </div>
                      `
                          : ""
                      }
                      ${
                        card.refTitle
                          ? `
                        <div class="back-row">
                          <h4>参考资料</h4>
                          <div>
                            <button type="button" class="btn sm secondary" data-act="rev-toggle-ref">
                              📎 ${FC.esc(card.refTitle)}（${rev.refDrawerOpen ? "收起侧栏" : "右侧展开"}）
                            </button>
                          </div>
                        </div>
                      `
                          : ""
                      }
                    </div>
                  `
                      : ""
                  }
                `
                }
              </div>
            </div>

            ${
              card && rev.refDrawerOpen
                ? `
              <aside class="side-drawer">
                <div class="drawer-head">
                  <div><h3>${FC.esc(card.refTitle)}</h3><p>来源正文快照 · 只读对照</p></div>
                  <button type="button" class="icon-btn sm" data-act="rev-toggle-ref">✕</button>
                </div>
                <div class="drawer-body" style="font-size:13px;line-height:1.75;color:var(--tau-ink-2)">
                  <p>现代 64 位处理器采用多级页表，将虚拟地址拆分为多段索引，按需为实际映射的页分配下级表项。</p>
                  <div class="math-block">VA[47:39] → VA[38:30] → VA[29:21] → VA[20:12] → Offset[11:0]</div>
                  <p>翻面后可在右侧伴随对照原文，不打断当前复习焦点。</p>
                </div>
              </aside>
            `
                : ""
            }
          </div>

          ${
            card
              ? `
            <div class="rev-dock">
              <div class="rev-dock-in">
                ${
                  rev.revealed
                    ? `
                  <div class="rating-grid">
                    ${[
                      ["again", "忘记", "1", "r-again"],
                      ["hard", "模糊", "2", "r-hard"],
                      ["good", "记得", "3", "r-good"],
                      ["easy", "轻松", "4", "r-easy"],
                    ]
                      .map(
                        ([k, lbl, key, cls]) => `
                      <button type="button" class="rate-btn ${cls} ${rec === k ? "rec" : ""}" data-act="rev-rate" data-rating="${k}">
                        <span class="kbd rk">${key}</span>
                        <b>${lbl}</b>
                        <span>${FC.esc(est[k].label)}</span>
                      </button>
                    `
                      )
                      .join("")}
                  </div>
                  <div class="key-hints">
                    <span><span class="kbd">1–4</span> 评分（忘记将插回本轮重考）</span>
                    <span><span class="kbd">⌘Z</span> 撤销上一张</span>
                    <span><span class="kbd">E</span> 编辑</span>
                    <span><span class="kbd">S</span> 暂停</span>
                  </div>
                `
                    : `
                  <div style="display:flex;justify-content:center;gap:10px">
                    <button type="button" class="btn primary" style="min-width:168px" data-act="rev-reveal">
                      ${card.type === "cloze" && state.clozeMode === "type" ? "提交并显示答案" : "显示答案"}
                    </button>
                    ${
                      card.type === "cloze" && state.clozeMode === "type"
                        ? `
                      <button type="button" class="btn ghost" data-act="rev-fill-fuzzy" title="填入带 1 字小错的答案测试宽松判分">试填容错样例</button>
                    `
                        : ""
                    }
                  </div>
                  <div class="key-hints">
                    <span><span class="kbd">Space</span> 显示答案</span>
                    <span><span class="kbd">E</span> 编辑</span>
                    <span><span class="kbd">S</span> 暂停</span>
                    <span><span class="kbd">Esc</span> 结束复习</span>
                  </div>
                `
                }
              </div>
            </div>
          `
              : ""
          }
        </div>
      </div>
    `;
  };
})(window.FC);

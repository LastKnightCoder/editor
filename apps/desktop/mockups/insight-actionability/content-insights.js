/* 场景 4 · 单篇内容洞见（对称平铺并排对比 + 常驻补写提示条） */

(function () {
  const { kindMeta, notes, contentDoc } = window.INSIGHT_DATA;
  const { initMockBar, initSidebar, showToast, bumpTodoCount, escapeHtml } = window.MOCK_SHELL;

  initMockBar("content");
  initSidebar("content");

  const blocks = contentDoc.blocks.map(b => ({ ...b, inlineLinked: false, appendedText: "" }));
  const marks = contentDoc.marks.map(m => ({ ...m }));

  const state = {
    selectedMarkId: "cm-dup",
    dockMode: "list", // 'list' | 'compare'
    showMergeDraft: false,
    activeGapStrip: false,
    gapDraftText: "",
  };

  const blocksEl = document.getElementById("doc-blocks");
  const dockEl = document.getElementById("content-dock");
  const pillEl = document.getElementById("cm-open-pill");
  const metaEl = document.getElementById("doc-meta-line");

  function getMark(id) {
    return marks.find(m => m.id === id);
  }

  function renderBlockText(block, mark) {
    let html = escapeHtml(block.text);
    if (mark && mark.phrase && block.text.includes(mark.phrase)) {
      if (block.inlineLinked) {
        const target = notes[mark.targetId];
        html = html.replace(
          escapeHtml(mark.phrase),
          `<span class="inline-cite" data-open-cmp="${mark.id}">↗ ${escapeHtml(target.title)}</span>`
        );
      } else if (mark.status === "open") {
        html = html.replace(
          escapeHtml(mark.phrase),
          `<span class="hl hl-${mark.kind}" data-pick-mark="${mark.id}">${escapeHtml(mark.phrase)}</span>`
        );
      }
    }
    if (block.appendedText) {
      html += ` <span style="color:var(--ok)">${escapeHtml(block.appendedText)}</span>`;
    }
    return html;
  }

  function renderBlocks() {
    const openCount = marks.filter(m => m.status === "open").length;
    pillEl.textContent = `${openCount} 条待处理`;
    metaEl.textContent = `文章 · 已处理 ${
      marks.filter(m => m.status === "linked").length
    } 条 · 剩余 ${openCount} 条洞见`;

    blocksEl.innerHTML = blocks
      .map(b => {
        const m = getMark(b.markId);
        const km = m ? kindMeta[m.kind] : null;
        const isSel = m && state.selectedMarkId === m.id;
        const showStrip = m && m.kind === "gap" && state.activeGapStrip && m.status === "open";

        return `
          <div class="doc-block ${isSel ? "selected" : ""}" data-block-mark="${m ? m.id : ""}">
            <p class="doc-p" contenteditable="true">${renderBlockText(b, m)}</p>

            ${
              m && m.status === "open"
                ? `
              <div class="block-pill" data-pick-mark="${m.id}">
                <span class="kind-tag ${km.cls}">${km.label}</span>
                <span>${escapeHtml(m.title)}</span>
                ${
                  m.kind === "gap" && !state.activeGapStrip
                    ? `<button class="btn btn-sm btn-soft" data-open-gap="1">去补写</button>`
                    : ""
                }
                ${
                  m.kind === "dup" || m.kind === "conflict"
                    ? `<button class="btn btn-sm btn-soft" data-open-cmp="${m.id}">并排对比</button>`
                    : ""
                }
              </div>
            `
                : m && m.status === "linked"
                  ? `<div class="block-pill"><span class="status-pill done">✓ ${escapeHtml(m.doneNote || "已闭环")}</span></div>`
                  : m && m.status === "deferred"
                    ? `<div class="block-pill"><span class="status-pill deferred">已加入待办收件箱</span></div>`
                    : ""
            }

            ${
              showStrip
                ? `
              <div class="gap-strip" id="gap-strip">
                <div style="display:flex;align-items:center;gap:6px">
                  <span class="kind-tag kind-gap">补写参考</span>
                  <b style="font-size:12.5px">${escapeHtml(m.title)}</b>
                  <span class="sp"></span>
                  <span class="dock-sub">打字时不消失</span>
                </div>
                <p class="flat-body">${escapeHtml(m.reason)}</p>
                <ul style="margin:0;padding-left:16px;font-size:12px;color:var(--ink-2)">
                  ${m.angles.map(a => `<li>${escapeHtml(a)}</li>`).join("")}
                </ul>
                <textarea
                  id="gap-textarea"
                  class="gap-strip-input"
                  placeholder="在这里直接补写这段空白（也可点下方“AI 起个开头”再改写）…"
                >${escapeHtml(state.gapDraftText)}</textarea>
                <div class="flat-actions">
                  <button class="btn btn-sm btn-primary" id="btn-gap-done" ${
                    state.gapDraftText.trim() ? "" : "disabled"
                  }>完成补写</button>
                  <button class="btn btn-sm btn-soft" id="btn-gap-starter">✨ AI 起个开头</button>
                  <button class="btn btn-sm btn-ghost" id="btn-gap-todo">加入待办</button>
                  <span class="sp"></span>
                  <button class="btn btn-sm btn-ghost" id="btn-gap-cancel">收起</button>
                </div>
              </div>
            `
                : ""
            }
          </div>
        `;
      })
      .join("");

    blocksEl.querySelectorAll("[data-pick-mark]").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        state.selectedMarkId = el.getAttribute("data-pick-mark");
        state.showMergeDraft = false;
        renderAll();
      });
    });

    blocksEl.querySelectorAll("[data-open-cmp]").forEach(el => {
      el.addEventListener("click", e => {
        e.stopPropagation();
        state.selectedMarkId = el.getAttribute("data-open-cmp");
        state.dockMode = "compare";
        state.showMergeDraft = false;
        renderAll();
      });
    });

    const openGapBtn = blocksEl.querySelector("[data-open-gap]");
    if (openGapBtn) {
      openGapBtn.addEventListener("click", e => {
        e.stopPropagation();
        state.selectedMarkId = "cm-gap";
        state.activeGapStrip = true;
        renderAll();
        const ta = document.getElementById("gap-textarea");
        if (ta) ta.focus();
      });
    }

    const ta = document.getElementById("gap-textarea");
    if (ta) {
      ta.addEventListener("input", () => {
        state.gapDraftText = ta.value;
        const doneBtn = document.getElementById("btn-gap-done");
        if (doneBtn) doneBtn.disabled = !state.gapDraftText.trim();
      });
      document.getElementById("btn-gap-starter").addEventListener("click", () => {
        const gm = getMark("cm-gap");
        state.gapDraftText = gm.starterDraft;
        renderBlocks();
        const nextTa = document.getElementById("gap-textarea");
        if (nextTa) nextTa.focus();
      });
      document.getElementById("btn-gap-done").addEventListener("click", () => {
        const gm = getMark("cm-gap");
        const b4 = blocks.find(x => x.id === "b4");
        const text = state.gapDraftText.trim();
        if (!text) return;
        b4.appendedText = text;
        gm.status = "linked";
        gm.doneNote = "已完成补写";
        state.activeGapStrip = false;
        state.gapDraftText = "";
        showToast("补写内容已并入正文，洞见标记为已完成", () => {
          b4.appendedText = "";
          gm.status = "open";
          state.activeGapStrip = true;
          state.gapDraftText = text;
          renderAll();
        });
        renderAll();
      });
      document.getElementById("btn-gap-todo").addEventListener("click", () => {
        const gm = getMark("cm-gap");
        gm.status = "deferred";
        state.activeGapStrip = false;
        bumpTodoCount(1);
        showToast("已将补写任务加入收件箱待办", () => {
          gm.status = "open";
          bumpTodoCount(-1);
          renderAll();
        });
        renderAll();
      });
      document.getElementById("btn-gap-cancel").addEventListener("click", () => {
        state.activeGapStrip = false;
        showToast("已收起补写条，未提交仍保持待处理");
        renderAll();
      });
    }
  }

  function renderCompareDock(m) {
    const target = notes[m.targetId];
    if (!target) {
      state.dockMode = "list";
      renderDock();
      return;
    }
    const km = kindMeta[m.kind];

    dockEl.innerHTML = `
      <div class="dock-head">
        <button class="btn btn-sm btn-ghost" id="btn-back-list" style="margin-left:-6px">← 洞见清单</button>
        <span class="sp"></span>
        <span class="kind-tag ${km.cls}">${km.label} · 并排编辑</span>
      </div>

      <div class="dock-sec" style="background:var(--surface-hover)">
        <div class="flat-title">${escapeHtml(m.title)}</div>
        ${
          m.kind === "dup" && m.delta
            ? `
          <div class="delta-list">
            <div><b>仅本篇有：</b>${escapeHtml(m.delta.onlyHere)}</div>
            <div><b>仅对方有：</b>${escapeHtml(m.delta.onlyThere)}</div>
          </div>
        `
            : ""
        }
        ${
          m.kind === "conflict"
            ? `
          <div class="delta-list">
            <div><b>本篇主张：</b>${escapeHtml(m.sideA)}</div>
            <div><b>对方主张：</b>${escapeHtml(m.sideB)}</div>
          </div>
        `
            : ""
        }
        <div class="flat-actions">
          ${
            m.kind === "dup"
              ? `
            <button class="btn btn-sm btn-primary" id="btn-toggle-merge">
              ${state.showMergeDraft ? "收起合并草稿" : "✨ AI 合并草稿"}
            </button>
            <button class="btn btn-sm" id="btn-doc-link">仅保留关联</button>
          `
              : m.kind === "conflict"
                ? `
            <button class="btn btn-sm btn-primary" id="btn-evolve-keep">按演化保留并关联</button>
            <button class="btn btn-sm" id="btn-discuss">对话讨论修改</button>
          `
                : `
            <button class="btn btn-sm btn-primary" id="btn-inline-link">正文插入引用</button>
            <button class="btn btn-sm" id="btn-doc-link">仅建立关联</button>
          `
          }
        </div>
      </div>

      ${
        m.kind === "dup" && state.showMergeDraft
          ? `
        <div class="merge-preview">
          <span class="sec-label" style="color:var(--accent-text)">综合双方增量的合并预览</span>
          <div>${escapeHtml(m.mergeDraft)}</div>
          <div class="flat-actions">
            <button class="btn btn-sm btn-soft" id="btn-apply-merge">替换左侧段落并完成</button>
            <button class="btn btn-sm btn-ghost" id="btn-hide-merge">取消</button>
          </div>
        </div>
      `
          : ""
      }

      <div class="dock-paper">
        <div class="sec-label" style="margin-bottom:8px">${escapeHtml(target.type)} · 右栏可直接编辑</div>
        <input class="doc-title-input" value="${escapeHtml(target.title)}" />
        <div class="doc-editor" contenteditable="true">
          ${target.body.map(p => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join("")}
        </div>
      </div>
    `;

    document.getElementById("btn-back-list").addEventListener("click", () => {
      state.dockMode = "list";
      renderDock();
    });

    const toggleMerge = document.getElementById("btn-toggle-merge");
    if (toggleMerge) {
      toggleMerge.addEventListener("click", () => {
        state.showMergeDraft = !state.showMergeDraft;
        renderDock();
      });
    }
    const hideMerge = document.getElementById("btn-hide-merge");
    if (hideMerge) {
      hideMerge.addEventListener("click", () => {
        state.showMergeDraft = false;
        renderDock();
      });
    }
    const applyMerge = document.getElementById("btn-apply-merge");
    if (applyMerge) {
      applyMerge.addEventListener("click", () => {
        const b = blocks.find(x => x.id === m.blockId);
        const oldText = b.text;
        b.text = m.mergeDraft;
        m.status = "linked";
        m.doneNote = "已合并增量并建立关联";
        state.showMergeDraft = false;
        state.dockMode = "list";
        showToast("已用合并草稿更新左侧段落并建立文档关联", () => {
          b.text = oldText;
          m.status = "open";
          renderAll();
        });
        renderAll();
      });
    }
    const docLink = document.getElementById("btn-doc-link");
    if (docLink) {
      docLink.addEventListener("click", () => {
        m.status = "linked";
        m.doneNote = `已建立文档级关联 ↔《${target.title}》`;
        state.dockMode = "list";
        showToast("已建立文档级关联（未改动原句）", () => {
          m.status = "open";
          renderAll();
        });
        renderAll();
      });
    }
    const evolveKeep = document.getElementById("btn-evolve-keep");
    if (evolveKeep) {
      evolveKeep.addEventListener("click", () => {
        m.status = "linked";
        m.doneNote = "按认知演化保留双方并关联";
        state.dockMode = "list";
        showToast("已按认知演化保留两篇原文并建立关联", () => {
          m.status = "open";
          renderAll();
        });
        renderAll();
      });
    }
    const discuss = document.getElementById("btn-discuss");
    if (discuss) {
      discuss.addEventListener("click", () => {
        showToast("已将双方冲突段落带入右栏 AI 对话");
      });
    }
    const inlineLink = document.getElementById("btn-inline-link");
    if (inlineLink) {
      inlineLink.addEventListener("click", () => {
        const b = blocks.find(x => x.id === m.blockId);
        b.inlineLinked = true;
        m.status = "linked";
        m.doneNote = "已在正文插入行内引用";
        state.dockMode = "list";
        showToast("已将高亮短语替换为行内引用芯片", () => {
          b.inlineLinked = false;
          m.status = "open";
          renderAll();
        });
        renderAll();
      });
    }
  }

  function renderDock() {
    const sel = getMark(state.selectedMarkId);
    if (state.dockMode === "compare" && sel && sel.targetId) {
      renderCompareDock(sel);
      return;
    }

    dockEl.innerHTML = `
      <div class="dock-head">
        <span class="dock-title">本篇洞见</span>
        <span class="sp"></span>
        <span class="dock-sub">${marks.length} 条</span>
      </div>
      <div class="dock-body">
        ${marks
          .map(m => {
            const km = kindMeta[m.kind];
            const isSel = state.selectedMarkId === m.id;
            const target = m.targetId ? notes[m.targetId] : null;
            return `
              <div class="flat-item ${isSel ? "selected" : ""}" data-cm-row="${m.id}">
                <div style="display:flex;align-items:center;gap:6px">
                  <span class="kind-tag ${km.cls}">${km.label}</span>
                  ${m.status === "linked" ? `<span class="status-pill done">✓ 已处理</span>` : ""}
                  ${m.status === "deferred" ? `<span class="status-pill deferred">已入待办</span>` : ""}
                </div>
                <div class="flat-title">${escapeHtml(m.title)}</div>
                <p class="flat-body">${escapeHtml(m.reason)}</p>
                ${
                  target
                    ? `<div><button class="note-chip" data-cm-cmp="${m.id}"><span class="dot"></span>${escapeHtml(target.title)}</button></div>`
                    : ""
                }
                ${
                  isSel && m.status === "open"
                    ? `
                  <div class="flat-actions">
                    ${
                      m.kind === "link"
                        ? `
                      <button class="btn btn-sm btn-primary" data-cm-act="inline" data-id="${m.id}">正文插入引用</button>
                      <button class="btn btn-sm" data-cm-act="doclink" data-id="${m.id}">仅建立关联</button>
                    `
                        : m.kind === "gap"
                          ? `
                      <button class="btn btn-sm btn-primary" data-cm-act="gap" data-id="${m.id}">文内展开补写条</button>
                    `
                          : `
                      <button class="btn btn-sm btn-primary" data-cm-act="compare" data-id="${m.id}">右栏并排对比</button>
                    `
                    }
                    <button class="btn btn-sm btn-ghost" data-cm-act="todo" data-id="${m.id}">加入待办</button>
                  </div>
                `
                    : ""
                }
              </div>
            `;
          })
          .join("")}
      </div>
    `;

    dockEl.querySelectorAll("[data-cm-row]").forEach(row => {
      row.addEventListener("click", () => {
        state.selectedMarkId = row.getAttribute("data-cm-row");
        renderAll();
      });
    });
    dockEl.querySelectorAll("[data-cm-cmp]").forEach(b => {
      b.addEventListener("click", e => {
        e.stopPropagation();
        state.selectedMarkId = b.getAttribute("data-cm-cmp");
        state.dockMode = "compare";
        renderAll();
      });
    });
    dockEl.querySelectorAll("[data-cm-act]").forEach(b => {
      b.addEventListener("click", e => {
        e.stopPropagation();
        const act = b.getAttribute("data-cm-act");
        const m = getMark(b.getAttribute("data-id"));
        if (!m) return;
        if (act === "compare") {
          state.dockMode = "compare";
          renderAll();
        } else if (act === "gap") {
          state.activeGapStrip = true;
          renderAll();
          const ta = document.getElementById("gap-textarea");
          if (ta) ta.focus();
        } else if (act === "inline") {
          const blk = blocks.find(x => x.id === m.blockId);
          blk.inlineLinked = true;
          m.status = "linked";
          m.doneNote = "已在正文插入行内引用";
          showToast("已将短语包裹为行内引用", () => {
            blk.inlineLinked = false;
            m.status = "open";
            renderAll();
          });
          renderAll();
        } else if (act === "doclink") {
          m.status = "linked";
          m.doneNote = "已建立文档级关联（未改原句）";
          showToast("已建立文档级关联（保留原句不变）", () => {
            m.status = "open";
            renderAll();
          });
          renderAll();
        } else if (act === "todo") {
          m.status = "deferred";
          bumpTodoCount(1);
          showToast("已加入收件箱待办", () => {
            m.status = "open";
            bumpTodoCount(-1);
            renderAll();
          });
          renderAll();
        }
      });
    });
  }

  function renderAll() {
    renderBlocks();
    renderDock();
  }

  document.getElementById("btn-show-list").addEventListener("click", () => {
    state.dockMode = "list";
    renderDock();
  });

  renderAll();
})();

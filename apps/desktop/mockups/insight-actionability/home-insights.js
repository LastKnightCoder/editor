/* 场景 5 · 首页「今日 · 洞见」就地行动 */

(function () {
  const { kindMeta, notes, mapInsights } = window.INSIGHT_DATA;
  const { initMockBar, initSidebar, showToast, bumpTodoCount, escapeHtml } = window.MOCK_SHELL;

  initMockBar("home");
  initSidebar("home");

  // 首页精选 4 条高价值洞见（覆盖 bridge / asked / pattern / gap）
  const items = ["m-bridge", "m-asked", "m-pattern", "m-gap"]
    .map(id => mapInsights.find(m => m.id === id))
    .filter(Boolean)
    .map(m => ({ ...m }));

  const listEl = document.getElementById("home-insight-list");
  const statEl = document.getElementById("home-open-stat");

  function primaryText(m) {
    if (m.kind === "bridge") return "建立文档级关联";
    if (m.kind === "asked") return "带着对话写卡片";
    if (m.kind === "gap") return "在创作模式起草文章";
    return "带着材料写卡片";
  }

  function render() {
    const openItems = items.filter(m => m.status === "open");
    statEl.textContent = openItems.length ? `${openItems.length} 条待处理` : "今日洞见已清空";
    const firstOpenId = openItems[0]?.id || null;

    listEl.innerHTML = items
      .filter(m => m.status !== "dismissed")
      .map(m => {
        const km = kindMeta[m.kind];
        const isFirstOpen = m.id === firstOpenId;
        const isDone = m.status !== "open";

        return `
          <article class="hi-item ${isDone ? "done" : ""}">
            <div class="hi-top">
              <span class="kind-tag ${km.cls}">${km.label}</span>
              ${m.status === "linked" ? `<span class="status-pill done">✓ 已建立关联</span>` : ""}
              ${m.status === "deferred" ? `<span class="status-pill deferred">已入收件箱待办</span>` : ""}
              <span class="sp"></span>
              <a class="btn btn-sm btn-ghost" href="index.html?mark=${encodeURIComponent(m.id)}" style="text-decoration:none">
                图谱中查看 ↗
              </a>
            </div>

            <div class="hi-title">${escapeHtml(m.title)}</div>
            <p class="hi-reason">${escapeHtml(m.reason)}</p>

            <div class="chip-row">
              ${m.items
                .map(nid => {
                  const n = notes[nid];
                  return `<span class="note-chip" style="cursor:default"><span class="dot"></span>${escapeHtml(n.title)}</span>`;
                })
                .join("")}
            </div>

            ${
              m.status === "open"
                ? `
              <div class="hi-actions">
                <button class="btn btn-sm ${isFirstOpen ? "btn-primary" : "btn-soft"}" data-hi-act="primary" data-id="${m.id}">
                  ${primaryText(m)}
                </button>
                ${
                  m.kind === "pattern" || m.kind === "asked"
                    ? `<button class="btn btn-sm" data-hi-act="compose" data-id="${m.id}">创作模式起草</button>`
                    : ""
                }
                ${
                  m.kind === "gap"
                    ? `<button class="btn btn-sm" data-hi-act="card" data-id="${m.id}">带着材料写卡片</button>`
                    : ""
                }
                <button class="btn btn-sm btn-ghost" data-hi-act="todo" data-id="${m.id}">加入待办</button>
                <button class="btn btn-sm btn-ghost" data-hi-act="dismiss" data-id="${m.id}">忽略</button>
              </div>
            `
                : `
              <div class="hi-actions">
                <button class="btn btn-sm btn-ghost" data-hi-act="undo" data-id="${m.id}">撤销恢复</button>
              </div>
            `
            }
          </article>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-hi-act]").forEach(btn => {
      btn.addEventListener("click", () => {
        const act = btn.getAttribute("data-hi-act");
        const m = items.find(x => x.id === btn.getAttribute("data-id"));
        if (!m) return;

        if (act === "primary") {
          if (m.kind === "bridge") {
            m.status = "linked";
            const [a, b] = m.items.map(id => notes[id].title);
            showToast(`已就地建立关联：〈${a}〉↔〈${b}〉`, () => {
              m.status = "open";
              render();
            });
            render();
          } else if (m.kind === "gap") {
            window.location.href = `compose-handoff.html?mark=${encodeURIComponent(m.id)}`;
          } else {
            window.location.href = `card-materials.html?mark=${encodeURIComponent(m.id)}`;
          }
        } else if (act === "compose") {
          window.location.href = `compose-handoff.html?mark=${encodeURIComponent(m.id)}`;
        } else if (act === "card") {
          window.location.href = `card-materials.html?mark=${encodeURIComponent(m.id)}`;
        } else if (act === "todo") {
          m.status = "deferred";
          bumpTodoCount(1);
          showToast(`已加入收件箱待办，并挂载 ${m.items.length} 篇涉及笔记`, () => {
            m.status = "open";
            bumpTodoCount(-1);
            render();
          });
          render();
        } else if (act === "dismiss") {
          m.status = "dismissed";
          showToast("已忽略该条洞见", () => {
            m.status = "open";
            render();
          });
          render();
        } else if (act === "undo") {
          if (m.status === "deferred") bumpTodoCount(-1);
          m.status = "open";
          render();
        }
      });
    });
  }

  render();
})();

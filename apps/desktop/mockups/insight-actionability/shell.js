/* AI 洞见可行动性重设计 · 共享控制条、窗口侧栏、Toast 与跨页导航 */

(function () {
  const PAGES = [
    { id: "map", href: "index.html", label: "1. 图谱 AI 洞见" },
    { id: "card", href: "card-materials.html", label: "2. 带着材料写卡片" },
    { id: "compose", href: "compose-handoff.html", label: "3. 创作模式起草" },
    { id: "content", href: "content-insights.html", label: "4. 单篇洞见对比/补写" },
    { id: "home", href: "home-insights.html", label: "5. 首页就地行动" },
  ];

  const NAV_ITEMS = [
    { id: "home", label: "首页", href: "home-insights.html", icon: "⌂" },
    { id: "map", label: "知识图谱", href: "index.html", icon: "◎" },
    { id: "card", label: "卡片", href: "card-materials.html", icon: "▤" },
    { id: "compose", label: "文章", href: "compose-handoff.html", icon: "✎" },
    { id: "content", label: "单篇洞见演示", href: "content-insights.html", icon: "✦" },
  ];

  function getTheme() {
    return localStorage.getItem("tau-mock-theme") || "cream";
  }

  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("tau-mock-theme", t);
    const btn = document.getElementById("mock-theme-btn");
    if (btn) btn.textContent = t === "cream" ? "深色 Cocoa" : "浅色 Cream";
  }

  function initMockBar(activeId, extraHtml) {
    applyTheme(getTheme());
    const bar = document.getElementById("mock-bar");
    if (!bar) return;

    const linksHtml = PAGES.map(
      p => `<a href="${p.href}" class="${p.id === activeId ? "on" : ""}">${p.label}</a>`
    ).join("");

    bar.innerHTML = `
      <b>AI 洞见交互稿</b>
      ${linksHtml}
      <span class="sp"></span>
      ${extraHtml ? `${extraHtml}<span class="mb-sep"></span>` : ""}
      <button class="mb-btn" id="mock-note-btn">隐藏说明</button>
      <button class="mb-btn" id="mock-theme-btn"></button>
    `;

    applyTheme(getTheme());
    document.getElementById("mock-theme-btn").addEventListener("click", () => {
      applyTheme(getTheme() === "cream" ? "cocoa" : "cream");
    });
    const noteBtn = document.getElementById("mock-note-btn");
    noteBtn.addEventListener("click", () => {
      document.body.classList.toggle("no-note");
      noteBtn.textContent = document.body.classList.contains("no-note") ? "显示说明" : "隐藏说明";
    });
  }

  function initSidebar(activeId) {
    const sb = document.getElementById("app-sidebar");
    if (!sb) return;
    sb.innerHTML = `
      <div class="sb-head">
        <div class="sb-logo">τ</div>
        <span>Tau 知识库</span>
      </div>
      <div class="sb-scroll">
        <div class="sb-group">
          <div class="sb-gt">工作区</div>
          ${NAV_ITEMS.map(
            item => `
            <a href="${item.href}" class="sb-item ${item.id === activeId ? "on" : ""}" style="text-decoration:none">
              <span style="width:16px;text-align:center;opacity:.8">${item.icon}</span>
              <span>${item.label}</span>
            </a>
          `
          ).join("")}
        </div>
        <div class="sb-group">
          <div class="sb-gt">待办与暂缓</div>
          <div class="sb-item" id="sb-todo-inbox" title="点击洞见里的“加入待办”会进入此处">
            <span style="width:16px;text-align:center;opacity:.8">☐</span>
            <span>收件箱待办</span>
            <span class="badge num" id="sb-todo-count">2</span>
          </div>
        </div>
      </div>
    `;
  }

  let toastTimer = null;
  function showToast(message, undoFn) {
    let host = document.getElementById("toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "toast-host";
      host.className = "toast-host";
      const win = document.querySelector(".win") || document.body;
      win.appendChild(host);
    }
    host.innerHTML = "";
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML = `<span>${message}</span>`;
    if (typeof undoFn === "function") {
      const btn = document.createElement("button");
      btn.textContent = "撤销";
      btn.addEventListener("click", () => {
        undoFn();
        host.innerHTML = "";
      });
      el.appendChild(btn);
    }
    host.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      host.innerHTML = "";
    }, 4500);
  }

  function bumpTodoCount(delta) {
    const el = document.getElementById("sb-todo-count");
    if (!el) return;
    const cur = parseInt(el.textContent || "2", 10);
    el.textContent = String(Math.max(0, cur + delta));
  }

  function getParam(name) {
    return new URLSearchParams(window.location.search).get(name);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  window.MOCK_SHELL = {
    initMockBar,
    initSidebar,
    showToast,
    bumpTodoCount,
    getParam,
    escapeHtml,
  };
})();

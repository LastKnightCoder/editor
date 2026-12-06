(function () {
  const root = (window.QuarkMockup = window.QuarkMockup || {});

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const ICONS = {
    quark:
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7"/><path d="M16.5 16.5 21 21"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/></svg>',
    folder:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4l2 2.5h7A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/></svg>',
    video:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="14" height="14" rx="2.5"/><path d="m17 10 4-2.5v9L17 14"/></svg>',
    audio:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
    search:
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    refresh:
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.36L21 8"/><path d="M21 3v5h-5"/></svg>',
    close:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    chevronDown:
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    chevronRight:
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
    check:
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"/></svg>',
    alert:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>',
    ban: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/></svg>',
    link: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 1 0-7.07-7.07L10.8 5.1"/><path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.3-1.3"/></svg>',
    loader:
      '<svg class="spin" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>',
    qr: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zm4 4h3v3h-3zm-4 2h2"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/></svg>',
  };

  function icon(name) {
    return ICONS[name] || "";
  }

  /* 伪二维码矢量占位（纯装饰示意，不依赖外部图片） */
  function renderQrVisual() {
    const blocks = [
      [1, 1],
      [2, 1],
      [3, 1],
      [5, 1],
      [7, 1],
      [9, 1],
      [1, 2],
      [3, 2],
      [6, 2],
      [9, 2],
      [1, 3],
      [2, 3],
      [3, 3],
      [5, 3],
      [8, 3],
      [9, 3],
      [4, 4],
      [6, 4],
      [7, 4],
      [1, 5],
      [3, 5],
      [5, 5],
      [6, 5],
      [8, 5],
      [10, 5],
      [2, 6],
      [4, 6],
      [7, 6],
      [9, 6],
      [1, 7],
      [2, 7],
      [3, 7],
      [5, 7],
      [8, 7],
      [10, 7],
      [1, 8],
      [3, 8],
      [6, 8],
      [7, 8],
      [9, 8],
      [1, 9],
      [2, 9],
      [3, 9],
      [5, 9],
      [8, 9],
      [10, 9],
      [5, 10],
      [6, 10],
      [9, 10],
      [10, 10],
    ];
    const rects = blocks
      .map(
        ([x, y]) =>
          `<rect x="${x * 10}" y="${y * 10}" width="8" height="8" rx="1.5" fill="#1E1B18"/>`
      )
      .join("");
    return `<svg width="112" height="112" viewBox="0 0 120 120" aria-hidden="true">${rects}</svg>`;
  }

  /* Toast 提示 */
  let toastTimer = null;
  function showToast(message) {
    const host = document.getElementById("toast-host");
    if (!host) return;
    host.innerHTML = `<div class="toast">${escapeHtml(message)}</div>`;
    const el = host.firstElementChild;
    requestAnimationFrame(() => el && el.classList.add("show"));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (el) el.classList.remove("show");
      setTimeout(() => {
        if (host.firstElementChild === el) host.innerHTML = "";
      }, 200);
    }, 2400);
  }

  /* ===== 自定义暖纸 @tau/ui Select（全局单浮层，无原生 <select>） ===== */
  const selectRegistry = new Map();
  let activeSelectId = null;
  let activePopover = null;

  function closeSelectPopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
    if (activeSelectId) {
      const btn = document.querySelector(`[data-select-trigger="${activeSelectId}"]`);
      if (btn) btn.setAttribute("aria-expanded", "false");
      activeSelectId = null;
    }
  }

  function renderSelect({
    id,
    value,
    options,
    size = "md",
    inline = false,
    disabled = false,
    width,
    onChange,
  }) {
    selectRegistry.set(id, { value, options, size, onChange });
    const current = options.find(opt => opt.value === value) || options[0];
    const classes = [
      "tau-select",
      inline ? "tau-select-inline" : "",
      size === "sm" ? "tau-select-sm" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const style = width ? ` style="width:${width}px;min-width:${width}px"` : "";
    return `
      <div class="${classes}"${style}>
        <button
          type="button"
          class="tau-select-trigger"
          data-select-trigger="${escapeHtml(id)}"
          aria-haspopup="listbox"
          aria-expanded="false"
          ${disabled ? "disabled" : ""}
        >
          <span class="tau-select-label">${escapeHtml(current ? current.label : "")}</span>
          <span class="tau-select-chevron">${icon("chevronDown")}</span>
        </button>
      </div>
    `;
  }

  function openSelectPopover(triggerEl, id) {
    const entry = selectRegistry.get(id);
    if (!entry) return;
    if (activeSelectId === id) {
      closeSelectPopover();
      return;
    }
    closeSelectPopover();

    const rect = triggerEl.getBoundingClientRect();
    const pop = document.createElement("div");
    pop.className = "tau-select-popover";
    pop.setAttribute("role", "listbox");
    pop.dataset.size = entry.size || "md";
    pop.style.minWidth = `${Math.max(rect.width, 148)}px`;

    pop.innerHTML = entry.options
      .map(
        opt => `
        <button
          type="button"
          class="tau-select-option"
          role="option"
          data-select-value="${escapeHtml(opt.value)}"
          aria-selected="${opt.value === entry.value ? "true" : "false"}"
        >
          <span class="tau-select-option-text">${escapeHtml(opt.label)}</span>
          <span class="tau-select-check">${icon("check")}</span>
        </button>
      `
      )
      .join("");

    document.body.appendChild(pop);
    const popRect = pop.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const openUp = spaceBelow < popRect.height && rect.top > popRect.height + 10;
    const left = Math.min(rect.left, window.innerWidth - popRect.width - 10);
    pop.style.left = `${Math.max(10, left)}px`;
    pop.style.top = `${openUp ? rect.top - popRect.height - 6 : rect.bottom + 6}px`;

    pop.addEventListener("click", e => {
      const optBtn = e.target.closest("[data-select-value]");
      if (!optBtn) return;
      const nextVal = optBtn.getAttribute("data-select-value");
      closeSelectPopover();
      if (typeof entry.onChange === "function" && nextVal !== entry.value) {
        entry.onChange(nextVal);
      }
    });

    triggerEl.setAttribute("aria-expanded", "true");
    activeSelectId = id;
    activePopover = pop;
  }

  document.addEventListener("click", e => {
    const trigger = e.target.closest("[data-select-trigger]");
    if (trigger) {
      e.stopPropagation();
      if (trigger.disabled) return;
      openSelectPopover(trigger, trigger.getAttribute("data-select-trigger"));
      return;
    }
    if (activePopover && !activePopover.contains(e.target)) {
      closeSelectPopover();
    }
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") closeSelectPopover();
  });

  window.addEventListener("scroll", closeSelectPopover, true);
  window.addEventListener("resize", closeSelectPopover);

  function renderSwitch({ checked, attrs = "", disabled = false }) {
    return `<button type="button" role="switch" class="tau-switch" aria-checked="${checked ? "true" : "false"}" ${disabled ? "disabled" : ""} ${attrs}></button>`;
  }

  function renderSegmented({ items, value, attrName, disabled = false }) {
    return `
      <div class="segmented">
        ${items
          .map(
            item => `
            <button
              type="button"
              class="segmented-item ${item.value === value ? "active" : ""}"
              data-${attrName}="${escapeHtml(item.value)}"
              ${disabled ? "disabled" : ""}
            >${escapeHtml(item.label)}</button>
          `
          )
          .join("")}
      </div>
    `;
  }

  root.ui = {
    escapeHtml,
    icon,
    renderQrVisual,
    showToast,
    renderSelect,
    closeSelectPopover,
    renderSwitch,
    renderSegmented,
  };
})();

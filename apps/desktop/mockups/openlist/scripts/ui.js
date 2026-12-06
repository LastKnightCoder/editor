(function () {
  const root = (window.OpenListMockup = window.OpenListMockup || {});

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  const ICONS = {
    openlist:
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="7" ry="2.8"/><path d="M5 5.5v6.2c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8V5.5"/><path d="M5 11.7v6.2c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-6.2"/></svg>',
    server:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="6.5" rx="2"/><rect x="3" y="13.5" width="18" height="6.5" rx="2"/><circle cx="7" cy="7.25" r="0.8" fill="currentColor"/><circle cx="7" cy="16.75" r="0.8" fill="currentColor"/></svg>',
    mount:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15a4 4 0 0 0 4 4h11a3.5 3.5 0 0 0 .8-6.9A5.5 5.5 0 0 0 8 9.2 4 4 0 0 0 3 15z"/></svg>',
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
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"/></svg>',
    alert:
      '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/></svg>',
    link: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 1 0-7.07-7.07L10.8 5.1"/><path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.3-1.3"/></svg>',
    lock: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/></svg>',
    wifiOff:
      '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 2l20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M5 12.859a10 10 0 0 1 5.17-2.69"/><path d="M19 12.859a10 10 0 0 0-2.007-1.523"/><path d="M12 20h.01"/></svg>',
    loader:
      '<svg class="spin" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>',
  };

  function icon(name) {
    return ICONS[name] || "";
  }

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

  /* 自定义暖纸 Select 浮层 */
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
      if (!trigger.disabled)
        openSelectPopover(trigger, trigger.getAttribute("data-select-trigger"));
      return;
    }
    if (activePopover && !activePopover.contains(e.target)) closeSelectPopover();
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
    showToast,
    renderSelect,
    closeSelectPopover,
    renderSwitch,
    renderSegmented,
  };
})();

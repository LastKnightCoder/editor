// 移动端数据库创建与首次引导 · 交互渲染脚本
(function () {
  const svgNS = "http://www.w3.org/2000/svg";

  const ICONS = {
    "chevron-left": [["path", { d: "m15 18-6-6 6-6" }]],
    "chevron-right": [["path", { d: "m9 18 6-6-6-6" }]],
    plus: [
      ["path", { d: "M5 12h14" }],
      ["path", { d: "M12 5v14" }],
    ],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
    x: [
      ["path", { d: "M18 6 6 18" }],
      ["path", { d: "m6 6 12 12" }],
    ],
    database: [
      ["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }],
      ["path", { d: "M3 5v14a9 3 0 0 0 18 0V5" }],
      ["path", { d: "M3 12a9 3 0 0 0 18 0" }],
    ],
    "cloud-download": [
      ["path", { d: "M12 13v8l-4-4" }],
      ["path", { d: "m12 21 4-4" }],
      ["path", { d: "M4.393 15.269A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.436 8.284" }],
    ],
    "cloud-check": [
      ["path", { d: "m17 15-5.5 5.5L9 18" }],
      ["path", { d: "M5 17.743A7 7 0 1 1 15.71 10h1.79a4.5 4.5 0 0 1 1.5 8.742" }],
    ],
    "refresh-cw": [
      ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
      ["path", { d: "M21 3v5h-5" }],
      ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
      ["path", { d: "M8 16H3v5" }],
    ],
    image: [
      ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2", ry: "2" }],
      ["circle", { cx: "9", cy: "9", r: "2" }],
      ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }],
    ],
    "shield-alert": [
      [
        "path",
        {
          d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
        },
      ],
      ["path", { d: "M12 8v4" }],
      ["path", { d: "M12 16h.01" }],
    ],
    smartphone: [
      ["rect", { width: "14", height: "20", x: "5", y: "2", rx: "2", ry: "2" }],
      ["path", { d: "M12 18h.01" }],
    ],
    info: [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "M12 16v-4" }],
      ["path", { d: "M12 8h.01" }],
    ],
    "triangle-alert": [
      ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" }],
      ["path", { d: "M12 9v4" }],
      ["path", { d: "M12 17h.01" }],
    ],
    "circle-check": [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "m9 12 2 2 4-4" }],
    ],
    ellipsis: [
      ["circle", { cx: "12", cy: "12", r: "1" }],
      ["circle", { cx: "19", cy: "12", r: "1" }],
      ["circle", { cx: "5", cy: "12", r: "1" }],
    ],
    trash: [
      ["path", { d: "M3 6h18" }],
      ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
      ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
    ],
    sparkles: [
      [
        "path",
        {
          d: "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z",
        },
      ],
    ],
    house: [
      ["path", { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" }],
      [
        "path",
        {
          d: "M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
        },
      ],
    ],
    layers: [
      [
        "path",
        {
          d: "m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z",
        },
      ],
      ["path", { d: "m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" }],
      ["path", { d: "m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" }],
    ],
    "notebook-pen": [
      ["path", { d: "M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" }],
      ["path", { d: "M2 6h4" }],
      ["path", { d: "M2 10h4" }],
      ["path", { d: "M2 14h4" }],
      ["path", { d: "M2 18h4" }],
      [
        "path",
        {
          d: "M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z",
        },
      ],
    ],
    user: [
      ["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" }],
      ["circle", { cx: "12", cy: "7", r: "4" }],
    ],
    signal: [
      ["path", { d: "M2 20h.01" }],
      ["path", { d: "M7 20v-4" }],
      ["path", { d: "M12 20v-8" }],
      ["path", { d: "M17 20V8" }],
      ["path", { d: "M22 4v16" }],
    ],
    wifi: [
      ["path", { d: "M12 20h.01" }],
      ["path", { d: "M2 8.82a15 15 0 0 1 20 0" }],
      ["path", { d: "M5 12.859a10 10 0 0 1 14 0" }],
      ["path", { d: "M8.5 16.429a5 5 0 0 1 7 0" }],
    ],
    battery: [
      ["rect", { width: "16", height: "10", x: "2", y: "7", rx: "2", ry: "2" }],
      ["line", { x1: "22", x2: "22", y1: "11", y2: "13" }],
      ["rect", { width: "11", height: "6", x: "4.5", y: "9", rx: "1", fill: "currentColor" }],
    ],
  };

  function icon(name, size) {
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "ic");
    svg.setAttribute("width", size);
    svg.setAttribute("height", size);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    (ICONS[name] || []).forEach(([tag, attrs]) => {
      const el = document.createElementNS(svgNS, tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      svg.appendChild(el);
    });
    return svg;
  }

  function renderChrome() {
    document.querySelectorAll("[data-status]").forEach(el => {
      el.innerHTML =
        '<span>9:41</span><span class="r"><span data-i="signal" data-s="14"></span><span data-i="wifi" data-s="14"></span><span data-i="battery" data-s="19"></span></span>';
    });
    document.querySelectorAll("[data-kb]").forEach(el => {
      const row = n => `<div class="rowk">${"<i></i>".repeat(n)}</div>`;
      el.innerHTML =
        `<div class="cand">${el.dataset.kb || ""}</div>` +
        row(10) +
        row(9) +
        `<div class="rowk"><i class="m"></i>${"<i></i>".repeat(7)}<i class="m"></i></div>` +
        `<div class="rowk"><i class="m"></i><i class="m"></i><i class="w"></i><i class="done">完成</i></div>`;
    });
    document.querySelectorAll(".phone").forEach(el => {
      if (!el.querySelector(".home-ind")) {
        el.insertAdjacentHTML("beforeend", '<span class="home-ind"></span>');
      }
    });
    document.querySelectorAll("[data-i]").forEach(el => {
      if (!el.querySelector("svg.ic")) {
        el.prepend(icon(el.dataset.i, Number(el.dataset.s || 16)));
      }
    });
  }

  function setupTheme() {
    const root = document.documentElement;
    const family = document.getElementById("theme-family");
    const mode = document.getElementById("theme-mode");
    const saved = (() => {
      try {
        return JSON.parse(localStorage.getItem("tau-mock-theme") || "{}");
      } catch {
        return {};
      }
    })();
    const apply = (theme, dark) => {
      root.dataset.theme = theme;
      root.dataset.mode = dark ? "dark" : "light";
      family.value = theme;
      mode.textContent = dark ? "深色" : "浅色";
      try {
        localStorage.setItem("tau-mock-theme", JSON.stringify({ theme, dark }));
      } catch {}
    };
    apply(saved.theme || "paper", Boolean(saved.dark));
    family.addEventListener("change", () => apply(family.value, root.dataset.mode === "dark"));
    mode.addEventListener("click", () => apply(root.dataset.theme, root.dataset.mode !== "dark"));
  }

  function fitScale() {
    const s = Math.max(0.68, Math.min(0.95, (window.innerHeight - 190) / 760));
    document.documentElement.style.setProperty("--s", s.toFixed(3));
  }

  function setupTabs() {
    const tabs = document.querySelectorAll(".tabs .tab");
    const show = key => {
      tabs.forEach(t => t.classList.toggle("on", t.dataset.tab === key));
      document
        .querySelectorAll(".scene")
        .forEach(s => s.classList.toggle("on", s.dataset.scene === key));
      history.replaceState(null, "", `#${key}`);
      window.scrollTo(0, 0);
    };
    tabs.forEach(t => t.addEventListener("click", () => show(t.dataset.tab)));
    const initial = location.hash.slice(1);
    show(document.querySelector(`[data-scene="${initial}"]`) ? initial : tabs[0].dataset.tab);
  }

  // 与桌面端 apps/desktop/src-electron/main/services/library-storage/files.ts 完全一致的库名校验
  function validateLibraryName(raw, existingNames) {
    const trimmed = String(raw || "")
      .trim()
      .normalize("NFC");
    const base = trimmed.replace(/\.db$/i, "");
    if (!base) {
      return { ok: false, kind: "empty", message: "请输入数据库名称" };
    }
    if (base === "." || base === "..") {
      return { ok: false, kind: "invalid", message: "不能使用 . 或 .. 作为数据库名称" };
    }
    if (base.length > 120) {
      return { ok: false, kind: "invalid", message: "名称最多 120 个字符" };
    }
    if (/[<>:"/\\|?*]/.test(base)) {
      return {
        ok: false,
        kind: "invalid",
        message: '名称不能包含 / \\ : * ? " < > |',
      };
    }
    if ([...base].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) {
      return { ok: false, kind: "invalid", message: "名称不能包含控制字符" };
    }
    if (/[. ]$/.test(base)) {
      return { ok: false, kind: "invalid", message: "名称不能以空格或点结尾" };
    }
    if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(base)) {
      return { ok: false, kind: "invalid", message: "这是系统保留名称，请换一个" };
    }
    const normalized = `${base}.db`;
    const key = normalized.toLowerCase();
    if (existingNames.some(item => item.toLowerCase() === key)) {
      return {
        ok: false,
        kind: "duplicate",
        normalized,
        display: base,
        message: "这台手机上已有同名数据库，请换一个名称",
      };
    }
    return { ok: true, normalized, display: base };
  }

  async function sha256Hex(text) {
    if (!window.crypto || !window.crypto.subtle) {
      // file:// 非安全上下文的展示兜底
      let h = 2166136261;
      for (const byte of new TextEncoder().encode(text)) {
        h ^= byte;
        h = Math.imul(h, 16777619);
      }
      return `(本地预览模拟哈希) ${(h >>> 0).toString(16).padStart(8, "0")}…`;
    }
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  }

  function setupPlayground() {
    const listEl = document.getElementById("play-db-list");
    const openBtn = document.getElementById("play-open-create");
    const scrim = document.getElementById("play-sheet-scrim");
    const sheet = document.getElementById("play-sheet");
    const closeBtn = document.getElementById("play-close-sheet");
    const input = document.getElementById("play-input");
    const inputBox = document.getElementById("play-input-box");
    const hint = document.getElementById("play-hint");
    const submitBtn = document.getElementById("play-submit");
    const toastEl = document.getElementById("play-toast");
    const outDisplay = document.getElementById("play-out-display");
    const outFile = document.getElementById("play-out-file");
    const outSync = document.getElementById("play-out-sync");
    if (!listEl || !input) return;

    const state = {
      active: "data.db",
      databases: [
        { name: "data.db", version: 42 },
        { name: "读书笔记.db", version: 5 },
      ],
      toastTimer: null,
    };

    const showToast = text => {
      toastEl.textContent = text;
      toastEl.classList.remove("hidden");
      clearTimeout(state.toastTimer);
      state.toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2600);
    };

    const renderList = () => {
      listEl.innerHTML = "";
      state.databases.forEach(db => {
        const display = db.name.replace(/\.db$/i, "");
        const isCurrent = db.name === state.active;
        const btn = document.createElement("button");
        btn.className = "row clickable";
        btn.innerHTML = `
          <span class="tile ${isCurrent ? "t-acc" : "t-mute"}" data-i="database" data-s="17"></span>
          <span class="mid">
            <b>${display}${isCurrent ? '<span class="pill acc">当前</span>' : ""}</b>
            <span class="sub">${db.version > 0 ? `已同步 · 版本 ${db.version}` : "仅本机 · 尚未同步"}</span>
          </span>
          ${isCurrent ? '<span class="check-bubble" data-i="check" data-s="13"></span>' : ""}
        `;
        btn.addEventListener("click", () => {
          if (state.active === db.name) return;
          state.active = db.name;
          renderList();
          showToast(`已切换到「${display}」`);
        });
        listEl.appendChild(btn);
      });
      renderChrome();
    };

    const updateValidation = async () => {
      const res = validateLibraryName(
        input.value,
        state.databases.map(d => d.name)
      );
      inputBox.classList.toggle("err", !res.ok && input.value.trim() !== "");
      submitBtn.disabled = !res.ok;

      if (!input.value.trim()) {
        hint.className = "hint";
        hint.textContent = "要和电脑同步，请输入与电脑相同的数据库名称（支持中文与空格）。";
        outDisplay.textContent = "—";
        outFile.textContent = "—";
        outSync.textContent = "—";
        return;
      }

      if (!res.ok) {
        hint.className = "hint err";
        hint.textContent = res.message;
        outDisplay.textContent = res.display || "无效";
        outFile.textContent = res.normalized || "拒绝创建";
        outSync.textContent = "—";
        return;
      }

      hint.className = "hint ok";
      hint.textContent = `将创建「${res.display}」，并自动切换过去。`;
      outDisplay.textContent = res.display;
      outFile.textContent = res.normalized;
      const digest = await sha256Hex(res.normalized);
      outSync.textContent = `tau-sync-v1/databases/${digest.slice(0, 14)}…/`;
    };

    const setSheetOpen = open => {
      scrim.classList.toggle("hidden", !open);
      sheet.classList.toggle("hidden", !open);
      if (open) {
        input.focus();
        void updateValidation();
      }
    };

    openBtn.addEventListener("click", () => setSheetOpen(true));
    closeBtn.addEventListener("click", () => setSheetOpen(false));
    scrim.addEventListener("click", () => setSheetOpen(false));
    input.addEventListener("input", () => void updateValidation());

    submitBtn.addEventListener("click", () => {
      const res = validateLibraryName(
        input.value,
        state.databases.map(d => d.name)
      );
      if (!res.ok) return;
      state.databases.push({ name: res.normalized, version: 0 });
      state.active = res.normalized;
      input.value = "";
      setSheetOpen(false);
      renderList();
      showToast(`已创建并切换到「${res.display}」`);
    });

    document.querySelectorAll("[data-sample]").forEach(btn => {
      btn.addEventListener("click", () => {
        setSheetOpen(true);
        input.value = btn.dataset.sample;
        void updateValidation();
      });
    });

    renderList();
    void updateValidation();
  }

  renderChrome();
  setupTheme();
  fitScale();
  window.addEventListener("resize", fitScale);
  setupTabs();
  setupPlayground();
})();

/* 浮层管理：弹窗、定位菜单、三态标签选择器与可撤回 Toast */
(function () {
  const MM = (window.MM = window.MM || {});

  let toastTimer = null;

  MM.toast = function (msg, undoFn) {
    const wrap = document.getElementById("toast-wrap");
    if (!wrap) return;
    if (toastTimer) clearTimeout(toastTimer);
    wrap.innerHTML = "";
    const el = document.createElement("div");
    el.className = "toast";
    el.innerHTML =
      "<span>" +
      MM.esc(msg) +
      "</span>" +
      (undoFn ? '<button class="toast-undo" type="button">撤回</button>' : "");
    if (undoFn) {
      el.querySelector(".toast-undo").addEventListener("click", function () {
        undoFn();
        wrap.innerHTML = "";
      });
    }
    wrap.appendChild(el);
    toastTimer = setTimeout(function () {
      wrap.innerHTML = "";
    }, 4600);
  };

  let activeSelectBtn = null;

  MM.closePop = function () {
    const wrap = document.getElementById("pop-wrap");
    if (activeSelectBtn) {
      activeSelectBtn.classList.remove("open");
      activeSelectBtn = null;
    }
    if (!wrap) return;
    wrap.hidden = true;
    wrap.innerHTML = "";
  };

  MM.openPop = function (anchorEl, html, width) {
    const wrap = document.getElementById("pop-wrap");
    const win = document.getElementById("win");
    if (!wrap || !win) return null;
    wrap.innerHTML =
      '<div class="pop" style="' + (width ? "width:" + width + "px" : "") + '">' + html + "</div>";
    wrap.hidden = false;
    const pop = wrap.firstElementChild;
    const wRect = win.getBoundingClientRect();
    let left = 240;
    let top = 80;
    if (anchorEl && anchorEl.getBoundingClientRect) {
      const aRect = anchorEl.getBoundingClientRect();
      left = aRect.left - wRect.left;
      top = aRect.bottom - wRect.top + 6;
    }
    const pRect = pop.getBoundingClientRect();
    if (left + pRect.width > wRect.width - 12) left = Math.max(12, wRect.width - pRect.width - 12);
    if (top + pRect.height > wRect.height - 12) top = Math.max(12, top - pRect.height - 42);
    pop.style.left = Math.round(left) + "px";
    pop.style.top = Math.round(top) + "px";
    return pop;
  };

  MM.closeDialog = function () {
    const mask = document.getElementById("dlg-mask");
    if (!mask) return;
    mask.hidden = true;
    mask.innerHTML = "";
  };

  MM.openDialog = function (html, sizeCls) {
    MM.closePop();
    const mask = document.getElementById("dlg-mask");
    if (!mask) return null;
    mask.innerHTML =
      '<div class="dlg ' + (sizeCls || "") + '" role="dialog" aria-modal="true">' + html + "</div>";
    mask.hidden = false;
    return mask.firstElementChild;
  };

  /* 自绘暖纸下拉选择器（替代系统原生 <select>） */
  MM.renderSelect = function (cfg) {
    const opts = cfg.options || [];
    const cur = opts.find(function (o) {
      return o.value === cfg.value;
    }) ||
      opts[0] || { value: "", label: "" };
    const cls = "c-sel" + (cfg.sizeCls ? " " + cfg.sizeCls : "") + (cfg.full ? " full" : "");
    const encOpts = MM.esc(JSON.stringify(opts));
    return (
      '<div class="c-sel-host" style="' +
      (cfg.full ? "width:100%" : "display:inline-flex") +
      '">' +
      (cfg.name || cfg.id
        ? '<input type="hidden"' +
          (cfg.id ? ' id="' + MM.esc(cfg.id) + '"' : "") +
          (cfg.name ? ' name="' + MM.esc(cfg.name) + '"' : "") +
          ' value="' +
          MM.esc(cur.value) +
          '">'
        : "") +
      '<button class="' +
      cls +
      '" type="button" data-c-sel="' +
      MM.esc(cfg.key || "") +
      '" ' +
      'data-c-opts="' +
      encOpts +
      '" data-c-val="' +
      MM.esc(cur.value) +
      '" ' +
      (cfg.ariaLabel ? 'aria-label="' + MM.esc(cfg.ariaLabel) + '"' : "") +
      ">" +
      '<span class="c-sel-val">' +
      MM.esc(cur.label) +
      "</span>" +
      '<span class="c-sel-ic">' +
      MM.ic("chevD", "sm") +
      "</span>" +
      "</button></div>"
    );
  };

  MM.openSelectMenu = function (btnEl, onPick) {
    if (activeSelectBtn === btnEl) {
      MM.closePop();
      return;
    }
    MM.closePop();
    let opts = [];
    try {
      opts = JSON.parse(btnEl.getAttribute("data-c-opts") || "[]");
    } catch (e) {
      opts = [];
    }
    const curVal = btnEl.getAttribute("data-c-val") || "";
    const w = Math.max(156, Math.round(btnEl.getBoundingClientRect().width));
    const html = opts
      .map(function (o) {
        const on = o.value === curVal;
        return (
          '<button class="pop-item' +
          (on ? " on" : "") +
          '" type="button" data-sel-opt="' +
          MM.esc(o.value) +
          '">' +
          "<span>" +
          MM.esc(o.label) +
          "</span>" +
          (on ? '<span class="sel-chk">' + MM.ic("check", "sm") + "</span>" : "") +
          "</button>"
        );
      })
      .join("");
    const pop = MM.openPop(btnEl, html, w);
    if (!pop) return;
    activeSelectBtn = btnEl;
    btnEl.classList.add("open");
    pop.querySelectorAll("[data-sel-opt]").forEach(function (item) {
      item.addEventListener("click", function () {
        const val = item.getAttribute("data-sel-opt");
        const found = opts.find(function (o) {
          return o.value === val;
        });
        const label = found ? found.label : val;
        btnEl.setAttribute("data-c-val", val);
        const valSpan = btnEl.querySelector(".c-sel-val");
        if (valSpan) valSpan.textContent = label;
        const hidden =
          btnEl.parentElement && btnEl.parentElement.querySelector('input[type="hidden"]');
        if (hidden) hidden.value = val;
        MM.closePop();
        if (onPick) onPick(val, label);
      });
    });
  };

  MM.allTags = function () {
    const set = new Set();
    MM.state.items.forEach(function (it) {
      it.tags.forEach(function (t) {
        set.add(t);
      });
    });
    return Array.from(set).sort(function (a, b) {
      return a.localeCompare(b, "zh-CN");
    });
  };

  /* 通用三态标签选择器（支持单条与批量勾选） */
  MM.openTagPicker = function (anchorEl, targetIds) {
    const targets = MM.state.items.filter(function (it) {
      return targetIds.indexOf(it.id) >= 0;
    });
    if (!targets.length) return;

    const tagStates = {};
    MM.allTags().forEach(function (tag) {
      const hit = targets.filter(function (it) {
        return it.tags.indexOf(tag) >= 0;
      }).length;
      tagStates[tag] = hit === 0 ? "off" : hit === targets.length ? "on" : "indet";
    });

    let query = "";
    const pop = MM.openPop(anchorEl, "", 246);
    if (!pop) return;

    function draw() {
      const keys = Object.keys(tagStates).sort(function (a, b) {
        return a.localeCompare(b, "zh-CN");
      });
      const filtered = query
        ? keys.filter(function (k) {
            return k.toLowerCase().indexOf(query.toLowerCase()) >= 0;
          })
        : keys;
      const canCreate = query.trim() && !tagStates[query.trim()];

      pop.innerHTML =
        '<div class="pop-head">设置标签（已选 ' +
        targets.length +
        " 项）</div>" +
        '<div class="pop-search"><input class="inp sm" id="tp-q" placeholder="搜索或输入新路径（如 技术/AI）" value="' +
        MM.esc(query) +
        '"></div>' +
        '<div class="pop-scroll">' +
        filtered
          .map(function (tag) {
            const st = tagStates[tag];
            const cls = st === "on" ? "on" : st === "indet" ? "indet" : "";
            const mark =
              st === "on" ? MM.ic("check", "sm") : st === "indet" ? MM.ic("minus", "sm") : "";
            return (
              '<button class="pop-item" type="button" data-tp-tag="' +
              MM.esc(tag) +
              '">' +
              '<span class="chk ' +
              cls +
              '">' +
              mark +
              "</span>" +
              "<span>" +
              MM.esc(tag) +
              "</span>" +
              "</button>"
            );
          })
          .join("") +
        (canCreate
          ? '<button class="pop-item" type="button" data-tp-new="' +
            MM.esc(query.trim()) +
            '">' +
            MM.ic("plus", "sm") +
            "<span>新建标签「" +
            MM.esc(query.trim()) +
            "」</span></button>"
          : "") +
        "</div>" +
        '<div class="pop-foot">' +
        '<button class="btn xs ghost" type="button" data-tp-cancel>取消</button>' +
        '<button class="btn xs pri" type="button" data-tp-apply>应用</button>' +
        "</div>";

      const inp = pop.querySelector("#tp-q");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(query.length, query.length);
        inp.addEventListener("input", function () {
          query = inp.value;
          draw();
        });
      }
      pop.querySelectorAll("[data-tp-tag]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          const tag = btn.getAttribute("data-tp-tag");
          tagStates[tag] = tagStates[tag] === "on" ? "off" : "on";
          draw();
        });
      });
      const newBtn = pop.querySelector("[data-tp-new]");
      if (newBtn) {
        newBtn.addEventListener("click", function () {
          const t = newBtn.getAttribute("data-tp-new");
          tagStates[t] = "on";
          query = "";
          draw();
        });
      }
      pop.querySelector("[data-tp-cancel]").addEventListener("click", MM.closePop);
      pop.querySelector("[data-tp-apply]").addEventListener("click", function () {
        MM.applyTagStates(targetIds, tagStates);
        MM.closePop();
      });
    }
    draw();
  };
})();

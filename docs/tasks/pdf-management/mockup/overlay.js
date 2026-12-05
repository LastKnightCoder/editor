// 弹层、对话框、toast。坐标都相对设计稿窗口 #win。
const $win = document.getElementById("win");
const $dlg = document.getElementById("dlg");
const $pop = document.getElementById("pop");
const $toast = document.getElementById("toast");
const OV = { pop: null, dlg: null };

function openPop(anchor, html, { align = "left", width, onClick, onInput } = {}) {
  closePop();
  const wr = $win.getBoundingClientRect();
  const ar = anchor.getBoundingClientRect();
  $pop.innerHTML = `<div class="pop" style="${width ? `width:${width}px;` : ""}">${html}</div>`;
  const el = $pop.firstElementChild;
  const w = el.offsetWidth || width || 220;
  let left = (align === "right" ? ar.right - w : ar.left) - wr.left;
  left = Math.max(8, Math.min(left, wr.width - w - 8));
  let top = ar.bottom - wr.top + 6;
  const h = el.offsetHeight || 0;
  if (h && top + h > wr.height - 8) top = Math.max(8, ar.top - wr.top - h - 6);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  OV.pop = { anchor, onClick, onInput };
  anchor.classList.add("open");
  anchor.closest(".tn")?.classList.add("menu");
  return el;
}

function closePop() {
  if (!OV.pop) return false;
  OV.pop.anchor.classList.remove("open");
  OV.pop.anchor.closest(".tn")?.classList.remove("menu");
  OV.pop = null;
  $pop.innerHTML = "";
  return true;
}

function menu(items, title = "") {
  return (
    (title ? `<div class="pt">${esc(title)}</div>` : "") +
    items
      .map(it => {
        if (it === "-") return '<div class="sep"></div>';
        return `<button class="mi ${it.on ? "on" : ""} ${it.danger ? "danger" : ""}" data-mi="${esc(it.k)}">${it.icon ? icon(it.icon, 15) : ""}<span>${esc(it.label)}</span>${it.hint ? `<em>${esc(it.hint)}</em>` : it.on ? `<em>${icon("check", 14)}</em>` : ""}</button>`;
      })
      .join("")
  );
}

function openDialog(html, { size = "", onClick, onInput } = {}) {
  closePop();
  $dlg.innerHTML = `<div class="ov" data-ov><div class="dlg ${size}">${html}</div></div>`;
  OV.dlg = { onClick, onInput };
  $dlg.querySelector("[autofocus]")?.focus();
  return $dlg.querySelector(".dlg");
}

function setDialog(html) {
  const el = $dlg.querySelector(".dlg");
  if (el) el.innerHTML = html;
}

function closeDialog() {
  if (!OV.dlg) return false;
  OV.dlg = null;
  $dlg.innerHTML = "";
  return true;
}

function toast(text, action) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span>${text}</span>${action ? `<button>${esc(action.label)}</button>` : ""}`;
  if (action)
    el.querySelector("button").onclick = () => {
      action.run();
      el.remove();
    };
  $toast.appendChild(el);
  while ($toast.children.length > 2) $toast.firstElementChild.remove();
  setTimeout(() => el.remove(), action ? 6000 : 3200);
}

$pop.addEventListener("click", e => {
  const mi = e.target.closest("[data-mi]");
  if (OV.pop?.onClick) OV.pop.onClick(e, mi?.dataset.mi);
});
$pop.addEventListener("input", e => OV.pop?.onInput?.(e));

$dlg.addEventListener("click", e => {
  if (e.target.matches("[data-ov]")) return closeDialog();
  if (e.target.closest("[data-close]")) return closeDialog();
  OV.dlg?.onClick?.(e, e.target.closest("[data-d]")?.dataset.d, e.target.closest("[data-d]"));
});
$dlg.addEventListener("input", e => OV.dlg?.onInput?.(e));

// 点击弹层外部关闭
document.addEventListener("mousedown", e => {
  if (OV.pop && !$pop.contains(e.target) && !OV.pop.anchor.contains(e.target)) closePop();
});

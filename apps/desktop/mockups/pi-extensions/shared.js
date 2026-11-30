/* Pi 扩展样板间 · 挂载、场景切换、主题、标注、缩放（视觉参考，非实现源） */

export const PLANS = [
  ["index.html", "总览"],
  ["manage.html", "扩展管理"],
  ["native.html", "对话中的原生交互"],
  ["plugin-detail.html", "插件详情 · Agent 扩展"],
];

export const ic = (name, cls = "") => `<i data-lucide="${name}" class="${cls}"></i>`;
export const anno = (text, style) => `<div class="anno" style="${style}">${text}</div>`;

function mockBar(file, title, key, scenes) {
  const plans = PLANS.map(
    ([f, t]) => `<a href="${f}" class="${f === file ? "on" : ""}">${t}</a>`
  ).join(" · ");
  const sc = scenes
    .map(([k, t]) => `<button data-s="${k}" class="${k === key ? "on" : ""}">${t}</button>`)
    .join("");
  return `<div class="mock-bar"><b>${title}</b>${plans}<div class="seg" id="scenes">${sc}</div><span class="sp"></span>
  <button class="mb-btn" id="tg-anno">标注 A</button><button class="mb-btn" id="tg-note">说明 N</button><button class="mb-btn" id="tg-mode">深浅</button></div>`;
}

export function rail(active = "chat") {
  const items = [
    ["chat", "message-square"],
    ["cards", "layers"],
    ["notes", "book-open"],
    ["plugin", "puzzle"],
  ];
  return `<nav class="rail">${items.map(([k, i]) => `<span class="r ${k === active ? "on" : ""}">${ic(i)}</span>`).join("")}<span class="sp"></span><span class="r">${ic("settings")}</span></nav>`;
}
export const titlebar = crumb =>
  `<div class="tb"><span class="dots"><i></i><i></i><i></i></span><span class="crumb">${crumb}</span></div>`;

export function mount({ file, title, scenes, render }) {
  let key = (location.hash || "#" + scenes[0][0]).slice(1);
  const ui = {};
  const fit = () => {
    const s = document.getElementById("scaler");
    const win = s && s.querySelector(".win");
    if (!win) return;
    s.style.height = "";
    const w = win.offsetWidth;
    const h = s.scrollHeight;
    const bar = document.querySelector(".mock-bar").offsetHeight;
    const k = Math.min(1, (window.innerWidth - 24) / w, (window.innerHeight - bar - 30) / h);
    s.style.transform = `scale(${k})`;
    s.style.height = h * k + "px";
    s.style.width = w * k + "px";
  };
  const draw = () => {
    const out = render(key, ui);
    document.getElementById("app").innerHTML =
      mockBar(file, title, key, scenes) +
      `<div class="stage"><div class="scaler" id="scaler">${out.html}</div></div><div class="mock-note">${out.note || ""}</div>`;
    window.lucide && window.lucide.createIcons();
    fit();
  };
  document.addEventListener("click", e => {
    const sb = e.target.closest("#scenes button");
    if (sb) {
      key = sb.dataset.s;
      history.replaceState(null, "", "#" + key);
      for (const k of Object.keys(ui)) delete ui[k];
      return draw();
    }
    if (e.target.closest("#tg-mode")) {
      const h = document.documentElement;
      h.dataset.mode = h.dataset.mode === "dark" ? "light" : "dark";
      return draw();
    }
    if (e.target.closest("#tg-anno")) return document.body.classList.toggle("show-anno");
    if (e.target.closest("#tg-note")) return document.body.classList.toggle("show-note");
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const [name, arg] = act.dataset.act.split(":");
    ui[name] = arg ?? !ui[name];
    draw();
  });
  document.addEventListener("keydown", e => {
    if (e.target.closest && e.target.closest("input")) return;
    if (e.key === "n" || e.key === "N") document.body.classList.toggle("show-note");
    if (e.key === "a" || e.key === "A") document.body.classList.toggle("show-anno");
  });
  window.addEventListener("resize", fit);
  draw();
}

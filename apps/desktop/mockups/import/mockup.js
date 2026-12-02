import { scenes, groups } from "./scenes.js";

const nav = document.querySelector("#scene-list");
const stage = document.querySelector("#stage");
const win = () => stage.querySelector(".window");

const render = id => {
  const scene = scenes[id] ?? scenes[Object.keys(scenes)[0]];
  stage.innerHTML = `
    <div class="note"><details><summary>${scene.title}：设计说明</summary><ul>${scene.notes
      .map(n => `<li>${n}</li>`)
      .join("")}</ul></details></div>
    ${scene.html()}`;
  for (const button of nav.querySelectorAll("button.scene"))
    button.setAttribute("aria-current", String(button.dataset.id === id));
  history.replaceState(null, "", `#${id}`);
  fit();
};

const fit = () => {
  const w = win();
  if (!w) return;
  w.style.transform = "";
  const available = stage.clientWidth - 48;
  const scale = Math.min(1, available / w.offsetWidth);
  w.style.transform = `scale(${scale})`;
  w.style.marginBottom = `${(scale - 1) * w.offsetHeight}px`;
};

nav.innerHTML = groups
  .map(
    group =>
      `<div class="grp">${group.name}</div>${group.ids
        .map(id => `<button class="scene" data-id="${id}">${scenes[id].title}</button>`)
        .join("")}`
  )
  .join("");
nav.addEventListener("click", event => {
  const button = event.target.closest("button.scene");
  if (button) render(button.dataset.id);
});
stage.addEventListener("click", event => {
  const go = event.target.closest("[data-go]");
  if (go) render(go.dataset.go);
});
document.querySelector("#mode").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  document.documentElement.dataset.mode = button.dataset.mode;
  for (const b of event.currentTarget.querySelectorAll("button"))
    b.setAttribute("aria-pressed", String(b === button));
});
addEventListener("resize", fit);
render(location.hash.slice(1) || "entry-settings");

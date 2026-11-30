lucide.createIcons();
document.querySelectorAll("[data-mode-btn]").forEach(
  b =>
    (b.onclick = () => {
      document.documentElement.dataset.mode = b.dataset.modeBtn;
      document
        .querySelectorAll("[data-mode-btn]")
        .forEach(x => x.setAttribute("aria-pressed", x === b));
    })
);
const $ = id => document.getElementById(id);
const icon = name => `<i data-lucide="${name}"></i>`;

// 场景 A：下载并开始转录
let aTimer;
function resetA() {
  clearInterval(aTimer);
  $("a-need").classList.remove("ok");
  $("a-title").textContent = "开始前需要下载 2 项，共约 1.1 GB";
  $("a-alt").style.display = "";
  document.querySelectorAll("#a-need li").forEach(li => {
    li.classList.remove("done");
    li.querySelector(".st").textContent = "未下载";
  });
  $("a-go").disabled = false;
  $("a-go").innerHTML = icon("download") + "下载并开始转录";
  lucide.createIcons();
}
$("a-go").onclick = () => {
  let p = 0;
  $("a-go").disabled = true;
  $("a-alt").style.display = "none";
  const items = document.querySelectorAll("#a-need li");
  aTimer = setInterval(() => {
    p += 4;
    const idx = p < 60 ? 0 : 1;
    items.forEach((li, i) => {
      if (i < idx || p >= 100) {
        li.classList.add("done");
        li.querySelector(".st").textContent = "已就绪";
      } else if (i === idx) {
        const part = i === 0 ? p / 0.6 : (p - 60) / 0.4;
        li.querySelector(".st").textContent = "下载中 " + Math.round(part) + "%";
      }
    });
    $("a-go").textContent = "下载中 " + Math.min(p, 100) + "%";
    if (p >= 100) {
      clearInterval(aTimer);
      $("a-need").classList.add("ok");
      $("a-title").textContent = "已就绪，正在开始转录…";
      $("a-go").textContent = "转录中…";
    }
  }, 90);
};
$("a-replay").onclick = resetA;

// 场景 C：设置落点
let cTimer;
function setFromIcon(name) {
  const svg = $("c-from").querySelector("svg");
  svg.outerHTML = icon(name);
  lucide.createIcons();
  $("c-from").querySelector("svg").classList.add("lead");
}
function runC() {
  clearInterval(cTimer);
  const t = $("c-target");
  t.classList.remove("fade");
  $("c-from").classList.remove("ready");
  setFromIcon("corner-down-right");
  $("c-from-text").innerHTML = "为「第 3 讲 · 傅里叶变换」的转录准备：需要 <b>Whisper small</b>";
  $("c-back").textContent = "返回";
  $("c-back").className = "link quiet";
  $("c-bar").style.display = "none";
  $("c-bar").firstElementChild.style.width = "0";
  $("c-dl").style.display = "";
  $("c-ds").textContent = "466 MB";
  t.querySelector(".badge")?.remove();
  setTimeout(() => t.classList.add("fade"), 1500);
}
$("c-dl").onclick = () => {
  let p = 0;
  $("c-dl").style.display = "none";
  $("c-bar").style.display = "";
  cTimer = setInterval(() => {
    p += 5;
    $("c-bar").firstElementChild.style.width = p + "%";
    $("c-ds").textContent = "466 MB · 下载中 " + p + "%";
    if (p < 100) return;
    clearInterval(cTimer);
    $("c-bar").style.display = "none";
    $("c-ds").textContent = "466 MB";
    const badge = document.createElement("span");
    badge.className = "badge ok";
    badge.textContent = "已下载";
    $("c-target").appendChild(badge);
    $("c-from").classList.add("ready");
    setFromIcon("circle-check");
    $("c-from-text").innerHTML = "<b>已就绪</b> · 可以继续「第 3 讲 · 傅里叶变换」的转录";
    $("c-back").textContent = "继续转录";
    $("c-back").className = "link";
  }, 80);
};
$("c-replay").onclick = runC;
runC();

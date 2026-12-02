const STATES = [
  ["tracks", "音视频分流下载"],
  ["single", "单流下载"],
  ["info", "获取信息"],
  ["error", "下载失败"],
];
const THEMES = [
  ["cocoa", "深色"],
  ["cream", "浅色"],
];
const COVERS = [
  ["photo", "有封面"],
  ["none", "无封面"],
];

const state = { s: "tracks", theme: "cocoa", cover: "photo", v: 38, a: 71 };
const PHOTO = "url(https://picsum.photos/seed/tau-video-note/960/540) center/cover";
// 无封面兜底：与 src/utils/cover.ts 的 coverGradientOfKey 同一色板与派生
const COVER_GRADIENTS = [
  "linear-gradient(140deg, #e8c4a8, #d9885f)",
  "linear-gradient(140deg, #ccd8c2, #96ab8a)",
  "linear-gradient(140deg, #c8d2dd, #92a5b8)",
  "linear-gradient(140deg, #e2cf9f, #c0a05e)",
  "linear-gradient(140deg, #e5c9c4, #c98d84)",
  "linear-gradient(140deg, #cfc8ba, #a39682)",
  "linear-gradient(140deg, #eccaa2, #d89a5e)",
  "linear-gradient(140deg, #d3dcc6, #a3b58e)",
  "linear-gradient(140deg, #cfe0dc, #9dbbb4)",
  "linear-gradient(140deg, #ddd4e0, #b3a3c4)",
  "linear-gradient(140deg, #eed3c2, #dd9a86)",
  "linear-gradient(140deg, #ddd8a5, #b3a860)",
];
const gradient = key => {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) | 0;
  return COVER_GRADIENTS[(Math.abs(h) * 7 + 3) % 12];
};
const cover = () => (state.cover === "photo" ? PHOTO : gradient("深入理解 React 并发渲染"));

const mb = v => `${((v / 100) * 212.4).toFixed(1)} MB`;
const track = (label, pct, detail) => `
  <div class="trk"><div class="row"><span>${label}</span><span>${detail}</span></div>
  <div class="bar"><div style="width:${pct}%"></div></div></div>`;

function tracksHtml() {
  if (state.s === "tracks")
    return (
      track("视频", state.v, `${mb(state.v)} / 212.4 MB`) +
      track("音频", state.a, `${((state.a / 100) * 18.6).toFixed(1)} MB / 18.6 MB`)
    );
  if (state.s === "single") return track("下载", state.v, `${state.v}%`);
  return "";
}
const sub = () =>
  ({
    tracks: "正在下载视频与音频…",
    single: `正在下载视频… ${state.v}%`,
    info: "正在获取视频信息…",
  })[state.s];

const statHtml = () => `
  <div class="stat">
    <span class="badge"><i data-lucide="loader-circle" class="spin"></i></span>
    <div style="min-width:0;flex:1"><div class="t1">正在缓存 Bilibili 视频</div><div class="t2">${sub()}</div></div>
  </div>`;

const errHtml = () => `
  <div class="stat" style="align-items:flex-start">
    <span class="badge err"><i data-lucide="circle-alert"></i></span>
    <div style="min-width:0;flex:1"><div class="t1">Bilibili 视频加载失败</div>
    <div class="t2" style="white-space:normal;color:var(--ink-2)">请求超时（ETIMEDOUT）</div></div>
  </div>
  <ul class="tips"><li>检查网络连接</li><li>确认已在插件设置中登录</li><li>稍后重试</li></ul>
  <button class="btn">重试</button>`;

const body = () =>
  state.s === "error"
    ? errHtml()
    : statHtml() + (tracksHtml() ? `<div class="tracks">${tracksHtml()}</div>` : "");

const OPTIONS = {
  a: {
    title: "A · 纸面同色",
    desc: "视频框与纸同色，细描边 + 卡片投影托出。最安静，改动只在视频框底色。",
    frame: () => `<div class="frame"><div class="inner">${body()}</div></div>`,
  },
  b: {
    title: "B · 封面柔化底",
    desc: "封面模糊后罩 72% 纸色作底，一眼认出是哪个视频；文字仍在纸色上，对比稳定。",
    frame: () =>
      `<div class="frame" style="--cover:${cover()}"><div class="cover"></div><div class="veil"></div><div class="inner">${body()}</div></div>`,
  },
  c: {
    title: "C · 封面 + 底部进度栏",
    desc: "画面区显示封面，进度收进下方纸色底栏（同播放器控件栏的位置）；就绪后封面原位换成视频。",
    frame: (bg = cover()) =>
      state.s === "error"
        ? `<div class="frame"><div class="err-body"><div class="inner">${errHtml()}</div></div></div>`
        : `<div class="frame" style="--cover:${bg}">
            <div class="pic"><span class="chip"><i data-lucide="download"></i>下载完成后即可播放</span></div>
            <div class="foot">${statHtml()}${tracksHtml() ? `<div class="tracks">${tracksHtml()}</div>` : ""}</div>
          </div>`,
  },
};

const transcript = `
  <div class="tr-head"><b>转录</b><span>视频就绪后可转录</span></div>
  ${[0, 1, 2].map(i => `<div class="tr-line"><span class="mono">00:0${i * 3}</span><i style="width:${[86, 64, 78][i]}%"></i></div>`).join("")}`;

function render() {
  document.documentElement.dataset.theme = state.theme;
  const seg = (list, key) =>
    list
      .map(
        ([k, l]) =>
          `<button class="mb-btn${state[key] === k ? " on" : ""}" data-k="${key}" data-v="${k}">${l}</button>`
      )
      .join("");
  document.getElementById("states").innerHTML =
    seg(STATES, "s") + `<span style="width:8px"></span>` + seg(COVERS, "cover");
  document.getElementById("themes").innerHTML = seg(THEMES, "theme");
  document.getElementById("grid").innerHTML = Object.entries(OPTIONS)
    .map(
      ([k, o]) => `<section class="opt ${k}"><h4>${o.title}</h4><p class="desc">${o.desc}</p>
      <div class="col-title">深入理解 React 并发渲染</div>${o.frame()}${transcript}</section>`
    )
    .join("");
  // 方案 C 已定稿：单列演示无封面兜底（远程直链 / 正文与白板里插入的视频）
  const samples = [
    ["深入理解 React 并发渲染", "Bilibili · 无封面"],
    ["https://cdn.example.com/lectures/week-03.mp4", "远程直链"],
    ["线性代数的本质 第 4 集", "YouTube · 封面加载失败"],
  ];
  document.getElementById("nocover").innerHTML = samples
    .map(
      ([
        key,
        label,
      ]) => `<section class="opt c"><h4>${label}</h4><p class="desc" style="min-height:0">渐变按「${key}」派生，同一个视频永远同一色。</p>
      ${OPTIONS.c.frame(gradient(key))}</section>`
    )
    .join("");
  lucide.createIcons();
}

document.addEventListener("click", e => {
  const b = e.target.closest("[data-k]");
  if (!b) return;
  state[b.dataset.k] = b.dataset.v;
  render();
});
render();

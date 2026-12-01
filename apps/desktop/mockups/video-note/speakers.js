/* 视频笔记 · 说话人区分样板间：复用视频笔记外壳，换成两人对谈的演示数据 */
import {
  mount,
  shell,
  frameLayout,
  head,
  toggle,
  player,
  frameSvg,
  trEmpty,
  fmt,
  VIDEO,
  CHAPTERS,
} from "./vn.js?v=1";

Object.assign(VIDEO, { title: "对谈｜做独立游戏的第七年", source: "B 站", dur: 2846, now: 1032 });
CHAPTERS.splice(
  0,
  CHAPTERS.length,
  { t: 0, title: "开场：为什么辞职做游戏" },
  { t: 610, title: "第一款游戏卖了多少" },
  { t: 980, title: "两个人怎么分工" },
  { t: 1720, title: "下一款想做什么" }
);

const SPEAKERS = {
  S1: { name: "主持人", hue: "var(--accent-text)" },
  S2: { name: "林川", hue: "var(--info)" },
};
const SEGMENTS = [
  { t: 986, sp: "S1", text: "你们工作室一直就两个人，这么多年是怎么分工的？" },
  { t: 993, sp: "S2", text: "其实一开始没有分工，什么都一起做，后来发现这样特别慢。" },
  { t: 1004, sp: "S2", text: "现在是我写程序和关卡，她负责美术和音乐，剧情两个人一起磨。" },
  { t: 1019, sp: "S1", text: "那意见不一样的时候谁说了算？" },
  { t: 1032, sp: "S2", text: "谁负责那一块谁说了算，但要先把理由讲清楚，讲不清楚就先放一放。" },
  { t: 1047, sp: "S2", text: "很多吵架是因为两个人想象的画面根本不是同一个，做个原型就不吵了。" },
  { t: 1063, sp: "S1", text: "所以原型是你们的沟通工具。" },
  { t: 1068, sp: "S2", text: "对，原型比文档好用太多了，丑一点没关系，能玩就行。" },
];
const NOW = 4;
const QUOTED = 5;
SEGMENTS.forEach(s => (s.ch = CHAPTERS.filter(c => c.t <= s.t).length - 1));

/* 演示画面：两人对坐，正在说话的那位亮一些 */
function scene(active = "S2", w = 320, h = 180) {
  const person = (x, on, hue) => `
    <circle cx="${x}" cy="78" r="22" fill="${on ? "#d9c2a8" : "#8c7f72"}"/>
    <rect x="${x - 34}" y="104" width="68" height="76" rx="26" fill="${on ? hue : "#4a4f5c"}"/>`;
  return `<svg viewBox="0 0 320 180" width="${w}" height="${h}"><rect width="320" height="180" fill="#1d1f26"/>
    <rect x="0" y="140" width="320" height="40" fill="#2a2c33"/>
    ${person(92, active === "S1", "#c9825c")}${person(228, active === "S2", "#5f86b8")}
    <rect x="140" y="128" width="40" height="26" rx="3" fill="#3a3d47"/></svg>`;
}

const thumb = () => "<i></i>";

function transcript({ names = true, sel = -1, renameHint = false } = {}) {
  let ch = -1,
    sp = "",
    out = "";
  SEGMENTS.forEach((s, i) => {
    if (s.ch !== ch) {
      ch = s.ch;
      sp = "";
      out += `<div class="vn-ch"><span class="tm">${fmt(CHAPTERS[ch].t)}</span>${CHAPTERS[ch].title}</div>`;
    }
    if (names && s.sp !== sp) {
      sp = s.sp;
      const who = SPEAKERS[sp];
      out += `<div class="an-who" style="--c:${who.hue}">${thumb(sp)}${who.name}${renameHint && i === 1 ? `<span class="ed">· 点名字可改</span>` : ""}</div>`;
    }
    let text = s.text;
    if (i === QUOTED)
      text = `<span class="q">${text}</span><span class="qi" title="已摘到「访谈笔记」"><i data-lucide="notebook-pen"></i></span>`;
    out += `<div class="vn-seg ${i === NOW ? "on" : ""} ${names && s.sp === "S1" ? "alt" : ""}" ${i === NOW ? 'data-scroll-to="0.3"' : ""}><span class="tm num">${fmt(s.t)}</span><span>${text}</span></div>`;
  });
  return `<div class="vn-scroll"><div class="vn-tr">${out}</div></div>`;
}

function notes(names) {
  const ts = t => `<span class="ts"><i data-lucide="play"></i>${fmt(t)}</span>`;
  return `
  <div class="vn-nhead">
    <button class="vn-tab on">访谈笔记</button><button class="vn-tab add" title="新建笔记"><i data-lucide="plus"></i></button>
    <span class="sp"></span>
    <button class="tool" title="插入当前时间戳"><i data-lucide="clock-3"></i><span class="lb">时间戳</span><span class="k">⌘⇧T</span></button>
    <button class="tool" title="截取当前帧"><i data-lucide="camera"></i><span class="lb">截帧</span><span class="k">⌘⇧S</span></button>
  </div>
  <div class="vn-scroll"><div class="vn-doc">
    <h1>访谈笔记</h1>
    <h3>两人工作室的分工</h3>
    <p>${ts(1004)}程序 + 关卡 / 美术 + 音乐，剧情一起磨。</p>
    <blockquote>${ts(1047)}很多吵架是因为两个人想象的画面根本不是同一个，做个原型就不吵了。${names ? `<span class="who">— 林川</span>` : ""}</blockquote>
    <p>原型当沟通工具：丑没关系，能玩就行。<span class="caret"></span></p>
  </div></div>`;
}
const menu = () => `
  <div class="an-menu sp-menu">
    <div class="it"><i data-lucide="sliders-horizontal"></i>本次转录设置…</div>
    <div class="it"><i data-lucide="refresh-cw"></i>重新转录</div>
    <div class="it"><i data-lucide="file-up"></i>导入字幕替换…</div>
    <div class="it on"><i data-lucide="users"></i>区分说话人</div>
    <div class="hint">按声音给字幕每句补上说话人，字幕文字不变。需要先把视频缓存到本机（约 412 MB）</div>
    <div class="dv"></div>
    <div class="it"><i data-lucide="wand-sparkles"></i>AI 优化断句</div>
    <div class="it"><i data-lucide="list-tree"></i>重新生成章节</div>
    <div class="it"><i data-lucide="subtitles"></i>挂载字幕</div>
    <div class="it"><i data-lucide="book-open"></i>AI 导出电子书</div>
  </div>`;

const renameDialog = () => `
  <div class="sp-mask"><div class="sp-dlg">
    <h4>改说话人名字</h4>
    <p class="d">改一次，这个视频里这个人的名字都会更新。下面是 TA 说话时的画面。</p>
    <div class="sp-faces">
      ${[993, 1032, 1068].map(t => `<figure>${scene("S2")}<figcaption>${fmt(t)}</figcaption></figure>`).join("")}
    </div>
    <input value="林川" />
    <p class="d" style="margin:14px 0 0">分错了？把这位并到另一位说话人：</p>
    <div class="merge"><button>合并到「主持人」</button></div>
    <div class="ft"><button class="btn">取消</button><button class="btn primary">保存</button></div>
  </div></div>`;

const optionsDialog = () => `
  <div class="sp-mask"><div class="sp-dlg">
    <h4>本次转录设置</h4>
    <p class="d">只对这个视频生效，默认值在 设置 › 语音转录。</p>
    <div class="sp-row"><div class="tx">识别语言</div><span class="sp-sel">自动识别<i data-lucide="chevron-down" style="width:13px"></i></span></div>
    <div class="sp-row"><div class="tx">区分说话人<div class="s">转录完成后按声音把每句归给说话人</div></div><span class="sp-sw"></span></div>
    <div class="sp-row"><div class="tx">说话人数</div><span class="sp-sel">2 人<i data-lucide="chevron-down" style="width:13px"></i></span></div>
    <div class="ft" style="margin-top:12px"><button class="btn">取消</button><button class="btn primary">开始转录</button></div>
  </div></div>`;

const STATES = [
  ["auto", "本机转录 · 自动区分"],
  ["captions", "平台字幕 · 手动区分"],
  ["busy", "缓存并区分中"],
  ["rename", "认人改名"],
  ["options", "本次转录设置"],
  ["single", "只有 1 人"],
];

mount("speakers.html", STATES, s => {
  const L = frameLayout(860);
  const names = ["auto", "rename"].includes(s);
  const watchW = Math.max(440, Math.min(760, Math.round(L.w * 0.56)));
  const meta = {
    auto: `· ${SEGMENTS.length} 段 · 2 位说话人`,
    captions: "· 平台字幕",
    busy: "· 平台字幕",
    rename: `· ${SEGMENTS.length} 段 · 2 位说话人`,
    options: "",
    single: "· 本机转录",
  }[s];
  const busy =
    s === "busy"
      ? `<span class="sp-busy">正在缓存视频 63%<span class="vn-prog"><i style="width:63%"></i></span></span><button class="ib" title="取消"><i data-lucide="x"></i></button>`
      : `<button class="ib" title="在转录中查找（⌘F）"><i data-lucide="search"></i></button><button class="ib on" title="跟随播放滚动"><i data-lucide="locate-fixed"></i></button>`;
  const active = SEGMENTS[NOW].sp;
  const frame = `${scene(active)}<span class="sub">${SEGMENTS[NOW].text}</span>`;
  const playerHTML = player({ sub: false }).replace(frameSvg(), frame);
  const tr = s === "options" ? trEmpty() : transcript({ names, renameHint: s === "auto" });
  const toast =
    s === "single"
      ? `<div class="vn-toast"><i data-lucide="users" style="width:14px"></i>只听出 1 位说话人，未按人分轮</div>`
      : "";

  const watch = `
    <div class="vn-col fix br" style="width:${watchW}px">
      <div style="padding:0 14px 6px 16px;flex:none">${playerHTML}</div>
      <div class="vn-sec" style="padding-left:24px"><b>转录</b><span>${meta}</span><span class="sp"></span>${s === "options" ? "" : busy}</div>
      ${tr}
    </div>`;
  const body = `
    ${head({ state: s === "options" ? "none" : "ok", right: toggle("message-circle", "展开对话", false, "⌘J") })}
    <div class="vn-body">${watch}<div class="vn-col grow vn-notes">${notes(names)}</div></div>
    ${toast}${s === "captions" ? menu() : ""}${s === "rename" ? renameDialog() : ""}${s === "options" ? optionsDialog() : ""}`;
  return shell(L, body).replaceAll("反向传播到底在做什么", VIDEO.title);
});

/* 音频笔记样板间 · 共享渲染（控制条 / 外壳 / 波形条 / 转录 / 笔记 / 对话） */
import { sidebar as baseSidebar, titlebar, icons } from "../chat/shared.js?v=3";
import {
  AUDIO,
  CHAPTERS,
  SPEAKERS,
  SEGMENTS,
  NOW_INDEX,
  QUOTED_INDEX,
  MARKS,
  NOTES,
  TREE,
  fmt,
  peaks,
} from "./an-data.js";
export { icons, fmt, AUDIO, CHAPTERS, SEGMENTS };

const PLANS = [
  ["index.html", "总览"],
  ["listen.html", "A 波形横贯"],
  ["listen-b.html", "B 波形在左栏"],
];

export const view = {
  width: +(localStorage.getItem("chat-mock-width") || 1440),
  tree: localStorage.getItem("an-mock-tree") === "1",
  speakers: localStorage.getItem("an-mock-speakers") !== "0",
};
const itemWidth = tree => view.width - 218 - 22 - (tree ? 252 : 0);
export function frameLayout(minItem) {
  const collapsed = view.tree && itemWidth(true) < minItem;
  const tree = view.tree && !collapsed;
  return { tree, collapsed, w: itemWidth(tree) };
}

export function mount(file, states, render) {
  const win = document.getElementById("win");
  let state =
    location.hash.slice(1) || new URLSearchParams(location.search).get("s") || states[0][0];
  const bar = document.createElement("div");
  bar.className = "mock-bar";
  bar.innerHTML = `
    <b>音频笔记 · 样板间</b>
    ${PLANS.map(([h, n]) => `<a href="${h}" class="${h === file ? "on" : ""}">${n}</a>`).join("")}
    <a href="../video-note/a-theater.html">对照：视频笔记</a>
    <span class="sp"></span>
    ${states.map(([k, l]) => `<button class="mb-btn" data-s="${k}">${l}</button>`).join("")}
    <label><input type="checkbox" id="mb-sp" ${view.speakers ? "checked" : ""} /> 说话人区分</label>
    <label><input type="checkbox" id="mb-tree" ${view.tree ? "checked" : ""} /> 文档树</label>
    <label>窗口宽 <select id="mb-width">${[1280, 1440, 1680, 1920].map(w => `<option ${w === view.width ? "selected" : ""}>${w}</option>`).join("")}</select></label>
    <button class="mb-btn" id="mb-theme">切换深浅</button>
    <button class="mb-btn" id="mb-note">方案说明</button>`;
  document.body.prepend(bar);

  document.documentElement.dataset.theme = localStorage.getItem("chat-mock-theme") || "cream";
  bar.querySelector("#mb-theme").onclick = () => {
    const next = document.documentElement.dataset.theme === "cream" ? "cocoa" : "cream";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("chat-mock-theme", next);
  };
  document.body.classList.add("no-note");

  const fit = () => {
    if (window.innerWidth < 100) return;
    const note = document.body.classList.contains("no-note")
      ? 0
      : (document.querySelector(".mock-note")?.offsetHeight || 0) + 18;
    const z = Math.min(
      1,
      (window.innerWidth - 24) / view.width,
      Math.max(0.35, (window.innerHeight - bar.offsetHeight - note - 24) / 820)
    );
    win.style.width = view.width + "px";
    win.style.zoom = z;
  };
  const draw = () => {
    win.innerHTML = render(state);
    icons();
    fit();
    win.querySelectorAll("[data-scroll-to]").forEach(el => {
      const box = el.closest(".vn-scroll");
      if (!box) return;
      let top = 0;
      for (let n = el; n && n !== box; n = n.offsetParent) top += n.offsetTop;
      box.scrollTop = Math.max(0, top - box.clientHeight * +(el.dataset.scrollTo || 0.33));
    });
    bar
      .querySelectorAll("[data-s]")
      .forEach(b => (b.style.borderColor = b.dataset.s === state ? "#e8b598" : ""));
  };
  bar
    .querySelectorAll("[data-s]")
    .forEach(b => (b.onclick = () => ((state = b.dataset.s), draw())));
  bar.querySelector("#mb-note").onclick = () => (document.body.classList.toggle("no-note"), fit());
  bar.querySelector("#mb-tree").onchange = e => {
    view.tree = e.target.checked;
    localStorage.setItem("an-mock-tree", view.tree ? "1" : "0");
    draw();
  };
  bar.querySelector("#mb-sp").onchange = e => {
    view.speakers = e.target.checked;
    localStorage.setItem("an-mock-speakers", view.speakers ? "1" : "0");
    draw();
  };
  bar.querySelector("#mb-width").onchange = e => {
    view.width = +e.target.value;
    localStorage.setItem("chat-mock-width", e.target.value);
    draw();
  };
  window.addEventListener("resize", fit);
  draw();
}

/* ── 外壳 ── */
const crumb = tree =>
  `<button class="ib ${tree ? "on" : ""}" title="文档树"><i data-lucide="panel-left"></i></button><span>项目</span><i data-lucide="chevron-right" style="width:13px;color:var(--ink-3)"></i><span>认知心理学</span><i data-lucide="chevron-right" style="width:13px;color:var(--ink-3)"></i><b>第 6 讲 工作记忆</b>`;

export function shell(layout, itemHTML) {
  const sb = baseSidebar().replace(
    '<div class="sb-item " title="项目">',
    '<div class="sb-item on" title="项目">'
  );
  const tree = layout.tree
    ? `<div class="vn-tree">${TREE.map(n => `<div class="n ${n.folder ? "f" : ""} ${n.on ? "on" : ""} ${n.lv ? "lv1" : ""}"><i data-lucide="${n.ic}"></i><span>${n.t}</span></div>`).join("")}</div>`
    : "";
  const toast = layout.collapsed
    ? `<div class="vn-toast"><i data-lucide="panel-left-close" style="width:14px"></i>窗口较窄，已收起文档树<button>展开</button></div>`
    : "";
  return `
    ${sb}
    <div class="col">
      ${titlebar(crumb(layout.tree))}
      <div class="main"><section class="paper vn-paper">
        ${tree}
        <div class="vn-item">${toast}${itemHTML}</div>
      </section></div>
    </div>`;
}

export const ONLINE = {
  title: "慢慢学 · 第 112 期 工作记忆与专注",
  source: "小宇宙 · 慢慢学",
};

export function head({ state = "ok", right = "", online = false } = {}) {
  const sp = view.speakers ? " · 2 位说话人" : "";
  const st = {
    none: "未转录",
    busy: "转录中 36%",
    rec: "录音中",
    ok: "已转录" + sp,
    cache: "已缓存到本机 · 已转录" + sp,
  }[state];
  const title = online ? ONLINE.title : AUDIO.title;
  const meta =
    state === "rec"
      ? `本机录音 · ${st}`
      : `${online ? ONLINE.source : AUDIO.source} · ${fmt(AUDIO.dur)} · ${st}`;
  return `
  <div class="vn-head">
    <i data-lucide="${online ? "podcast" : "audio-lines"}"></i>
    <span class="t">${title}</span>
    <span class="m">${meta}</span>
    <span class="sp"></span>
    ${right}
    ${online ? `<button class="ib" title="在小宇宙打开原单集"><i data-lucide="external-link"></i></button>` : ""}
    <button class="ib" title="更多：重新转录 / 本次转录设置（含区分说话人）/ AI 优化断句 / 重新生成章节 / 导出音频"><i data-lucide="more-horizontal"></i></button>
  </div>`;
}

export const toggle = (ic, label, on, kb = "") =>
  `<button class="ib ${on ? "on" : ""}" title="${label}${kb ? `（${kb}）` : ""}"><i data-lucide="${ic}"></i></button>`;

/* ── 波形条：章节名 / 真实波形（章节处断开）/ 笔记刻度 / 控件 ── */
const BARS = 220;
const pct = t => (t / AUDIO.dur) * 100;
const curChapter = () => CHAPTERS.filter(c => c.t <= AUDIO.now).length - 1;

function chapRow() {
  const bounds = [...CHAPTERS.map(c => c.t), AUDIO.dur];
  return `<div class="an-chaps">${CHAPTERS.map(
    (c, i) =>
      `<span class="${i === curChapter() ? "on" : ""}" style="left:${pct(bounds[i])}%;width:${pct(bounds[i + 1] - bounds[i])}%" title="${c.title}">${c.title}</span>`
  ).join("")}</div>`;
}

function marksRow(showIndex) {
  const ic = { ts: "clock-3", quote: "quote", flag: "bookmark" };
  return `<div class="an-marks">${MARKS.map(
    (m, i) => `
    <span class="vn-mark ${m.kind} ${i === showIndex ? "show" : ""}" style="left:${pct(m.t)}%">
      <span class="tip"><b>${fmt(m.t)}</b>${m.label}<span class="src"><i data-lucide="${ic[m.kind]}" style="width:11px;height:11px;vertical-align:-1px"></i> 课堂笔记 · 点击跳到这里</span></span>
    </span>`
  ).join("")}</div>`;
}

export function strip({ showMark = -1, chapters = true, n = BARS, narrow = false } = {}) {
  const bars = peaks(n)
    .map(v => `<i style="height:${Math.round(v * 100)}%"></i>`)
    .join("");
  const gaps = !chapters
    ? ""
    : CHAPTERS.slice(1)
        .map(c => `<span class="chap-gap" style="left:${pct(c.t)}%"></span>`)
        .join("");
  return `
  <div class="an-strip ${narrow ? "narrow" : ""}">
    ${chapters ? chapRow() : `<div class="an-chaps"><span style="left:0;box-shadow:none">转录后自动分章节</span></div>`}
    <div class="an-wave" style="--p:${pct(AUDIO.now)}%" title="点击或拖动跳转；悬停预览时间">
      <div class="bars">${bars}</div><div class="bars played">${bars}</div>${gaps}
      <span class="head" style="left:${pct(AUDIO.now)}%" data-t="${fmt(AUDIO.now)}"></span>
    </div>
    ${marksRow(showMark)}
    <div class="an-ctl">
      <button class="ib skip" title="后退 15 秒（←）"><i data-lucide="rotate-ccw"></i><em>15</em></button>
      <button class="play" title="播放 / 暂停（空格）"><i data-lucide="pause"></i></button>
      <button class="ib skip" title="前进 15 秒（→）"><i data-lucide="rotate-cw"></i><em>15</em></button>
      <span class="tc">${fmt(AUDIO.now)} <em>/ ${fmt(AUDIO.dur)}</em></span>
      <span class="chap">${chapters ? CHAPTERS[curChapter()].title : ""}</span>
      <button class="chip on" title="播放时跳过长停顿"><i data-lucide="fast-forward"></i>跳过静音</button>
      <button class="chip mono" title="倍速">1.5×</button>
      <button class="ib" title="音量"><i data-lucide="volume-2"></i></button>
    </div>
  </div>`;
}

/* 录音中：已录部分实时画波形，播放头停在最右；结束后自动转录 */
export function recStrip({ n: total = BARS, narrow = false } = {}) {
  const rec = 760; // 12:40
  const n = Math.round(total * 0.56);
  const bars = peaks(total)
    .slice(0, n)
    .map(v => `<i style="height:${Math.round(v * 100)}%"></i>`)
    .join("");
  return `
  <div class="an-strip ${narrow ? "narrow" : ""}">
    <div class="an-chaps"><span style="left:0;width:56%;box-shadow:none">实时波形 · 输入电平正常</span></div>
    <div class="an-wave rec">
      <div class="bars" style="right:44%">${bars}</div>
      <span class="base" style="left:56%"></span>
      <span class="head" style="left:56%" data-t="${fmt(rec)}"></span>
    </div>
    <div class="an-marks">
      <span class="vn-mark ts" style="left:${(260 / 1360) * 100}%"></span>
      <span class="vn-mark flag" style="left:${(540 / 1360) * 100}%"></span>
      <span class="vn-mark ts" style="left:${(700 / 1360) * 100}%"></span>
    </div>
    <div class="an-ctl">
      <span class="live">录音中</span>
      <span class="tc" style="color:var(--ink-1)">${fmt(rec)}</span>
      <span class="dev"><i data-lucide="mic"></i>MacBook Pro 麦克风<i data-lucide="chevron-down"></i></span>
      <span class="chap"></span>
      <button class="ib" title="暂停录音"><i data-lucide="pause"></i></button>
      <button class="stop" title="结束录音（⌘⇧R）"><i data-lucide="square"></i>结束录音</button>
    </div>
  </div>`;
}

/* ── 转录：说话人分轮 + 章节段头 ── */
export const selPop = () => `
  <span class="vn-pop">
    <button class="pri"><i data-lucide="notebook-pen"></i>摘到笔记<span class="k">⌘⇧E</span></button>
    <button><i data-lucide="sparkles"></i>问 AI</button>
    <i class="dv"></i>
    <button title="从这句播放"><i data-lucide="play"></i></button>
    <button title="复制"><i data-lucide="copy"></i></button>
  </span>`;

const ONLINE_NAMES = { a: "主播 · 阿青", b: "嘉宾 · 林医生" };

export function transcriptList({ sel = -1, online = false } = {}) {
  let ch = -1,
    sp = "",
    out = "";
  SEGMENTS.forEach((s, i) => {
    if (s.ch !== ch) {
      ch = s.ch;
      sp = "";
      out += `<div class="vn-ch"><span class="tm">${fmt(CHAPTERS[ch].t)}</span>${CHAPTERS[ch].title}</div>`;
    }
    if (view.speakers && s.sp !== sp) {
      sp = s.sp;
      const who = SPEAKERS[sp];
      const name = online ? ONLINE_NAMES[sp] : who.name;
      out += `<div class="an-who" style="--c:${who.hue}"><i></i>${name}${i === 4 ? `<span class="ed">· 点名字可改</span>` : ""}</div>`;
    }
    const on = i === NOW_INDEX;
    let text = s.text;
    if (i === QUOTED_INDEX)
      text = `<span class="q">${text}</span><span class="qi" title="已摘到「课堂笔记」"><i data-lucide="notebook-pen"></i></span>`;
    if (i === sel)
      text = `<span class="vn-sel">${text.slice(0, 20)}${selPop()}</span>${text.slice(20)}`;
    out += `<div class="vn-seg ${on ? "on" : ""} ${s.sp === "b" ? "alt" : ""}" ${on || i === sel ? 'data-scroll-to="0.3"' : ""}><span class="tm num">${fmt(s.t)}</span><span>${text}</span></div>`;
  });
  return `<div class="vn-tr">${out}</div>`;
}

/* ── 笔记：工具从「时间戳 / 截帧」换成「时间戳 / 书签 / 摘当前句」 ── */
export function notesHead({ rec = false } = {}) {
  return `
  <div class="vn-nhead">
    ${NOTES.map((n, i) => `<button class="vn-tab ${i === 0 ? "on" : ""}">${n.title}</button>`).join("")}
    <button class="vn-tab add" title="新建笔记"><i data-lucide="plus"></i></button>
    <span class="sp"></span>
    <button class="tool" title="在光标处插入当前时间"><i data-lucide="clock-3"></i><span class="lb">时间戳</span><span class="k">⌘⇧T</span></button>
    <button class="tool" title="在当前时间打一个书签，不打断书写"><i data-lucide="bookmark"></i><span class="lb">书签</span><span class="k">⌘⇧B</span></button>
    ${rec ? "" : `<button class="tool" title="把正在播放的这一句摘进笔记"><i data-lucide="quote"></i><span class="lb">摘当前句</span><span class="k">⌘⇧U</span></button>`}
    <button class="ib" title="笔记操作：重命名 / 删除 / 在别处使用"><i data-lucide="more-horizontal"></i></button>
  </div>`;
}

export function noteDoc({ typing = true, rec = false, online = false } = {}) {
  const ts = t => `<span class="ts"><i data-lucide="play"></i>${fmt(t)}</span>`;
  const flag = t => `<span class="flag"><i data-lucide="bookmark"></i>${fmt(t)}</span>`;
  if (rec)
    return `
  <div class="vn-doc">
    <h1>第 6 讲 工作记忆</h1>
    <p>${ts(260)}上节课的问题：注意的「瓶颈」到底在前还是在后——老师说今天用工作记忆回答。</p>
    <p>${flag(540)}</p>
    <h3>多成分模型</h3>
    <p>${ts(700)}语音环路 · 视空间画板 · 中央执行，三个部件<span class="caret"></span></p>
  </div>`;
  return `
  <div class="vn-doc">
    <h1>${online ? "工作记忆与专注" : "第 6 讲 工作记忆"}</h1>
    <h3>短时记忆不是一个盒子</h3>
    <p>${ts(512)}以前的模型把短时记忆当成容量固定的盒子（7±2），今天要拆开它。</p>
    <h3>多成分模型（Baddeley &amp; Hitch, 1974）</h3>
    <blockquote>${ts(994)}它大概只能撑两秒钟的内容，超过两秒不复述，就开始掉。${view.speakers ? `<span class="who">— ${online ? "阿青" : "周老师"}</span>` : ""}</blockquote>
    <ul>
      <li><b>语音环路</b>：默念、复述；有歌词的歌会抢它 ${flag(1040)}</li>
      <li><b>视空间画板</b>：图像与位置</li>
      <li><b>中央执行</b>：不存东西，只分配注意力</li>
    </ul>
    <p>${ts(1104)}${typing ? `瓶颈在<b>调度</b>，不在存储。那「一心二用」其实是在两个任务之间快速切换？<span class="caret"></span>` : `<span class="ph">边听边记…</span>`}</p>
  </div>`;
}

/* ── 对话 ── */
export function chatCol() {
  return `
    <div class="vn-sec"><b>对话</b><span>· 基于本段录音</span><span class="sp"></span>
      <button class="ib" title="新会话"><i data-lucide="square-pen"></i></button>
      <button class="ib" title="收起（⌘J）"><i data-lucide="x"></i></button>
    </div>
    <div class="vn-scroll vn-chat thread"><div class="thread-inner" style="max-width:none">
      <div class="msg msg-user"><div class="bubble">
        <div class="vn-quote"><span class="vn-cite">18:24</span>所以工作记忆的瓶颈，很多时候不在存储，而在这个调度员一次只能管一件事。</div>
        这和上节课讲的「注意瓶颈」是一回事吗？
      </div></div>
      <div class="msg">
        <div class="ai-meta"><span class="ai-avatar"><i data-lucide="sparkles"></i></span>Claude Sonnet 5<span>·</span><span class="num">10:32</span></div>
        <div class="md">
          <p>老师在这节课里把两者接上了：中央执行负责<b>分配注意力</b> <span class="vn-cite">17:42</span>，所以「调度员一次只能管一件事」就是注意瓶颈在工作记忆里的表现。</p>
          <p>区别在于上节课讲的是信息<b>进不进得来</b>，这里讲的是进来之后<b>能同时处理多少</b>。前排同学问的「能不能练」老师留到了提问环节 <span class="vn-cite">19:32</span>，那一章可能有答案。</p>
        </div>
        <div class="msg-actions show">
          <button class="ib" title="复制"><i data-lucide="copy"></i></button>
          <button class="ib" title="插入到笔记"><i data-lucide="notebook-pen"></i></button>
          <button class="ib" title="重新生成"><i data-lucide="refresh-cw"></i></button>
        </div>
      </div>
    </div></div>
    <div class="composer-wrap" style="padding:0 12px 12px">
      <div class="composer">
        <textarea rows="1" placeholder="问问这段录音…（划选转录可带上原句）"></textarea>
        <div class="row">
          <button class="ib" title="@ 引用"><i data-lucide="at-sign"></i></button>
          <button class="model">Sonnet 5<i data-lucide="chevron-down"></i></button>
          <span class="sp"></span>
          <span class="ring" title="上下文 31%"></span>
          <button class="send"><i data-lucide="arrow-up"></i></button>
        </div>
      </div>
    </div>`;
}

/* ── 空态 ── */
export function trEmpty() {
  return `
  <div class="vn-empty">
    <i data-lucide="captions"></i>
    <div>还没有转录。转录后能跟着文字听、划句子摘到笔记，<br />也能让 AI 基于录音内容回答</div>
    <button class="btn primary">开始转录</button>
    <div class="s">在本机识别；开了「区分说话人」会按人分轮。已有字幕或歌词文件可直接拖进来</div>
  </div>`;
}

export function trBusy() {
  return `
  <div class="vn-empty">
    <i data-lucide="audio-lines"></i>
    <div>正在识别语音 · 36%</div>
    <span class="vn-prog"><i style="width:36%"></i></span>
    <div class="s">可以先听先记，时间戳和书签不依赖转录</div>
    <button class="btn" style="height:26px">取消</button>
  </div>`;
}

export function trRec() {
  return `
  <div class="an-recnote">
    <i data-lucide="mic"></i>
    <div>正在录音。结束后自动转录，转录完成前就可以记笔记，<br />时间戳和书签会对上录音里的时间。</div>
    <div class="s">录音存在本机项目里；锁屏、切到别的页面也会继续录</div>
  </div>`;
}

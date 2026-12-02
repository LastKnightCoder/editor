// 分享阅读页重设计稿：正文、明暗/设备切换、FadeScroll 渐隐与滚动条显隐、举报浮层与复制提示。
const CHART = `<svg viewBox="0 0 600 300" preserveAspectRatio="none"><polyline fill="none" stroke="var(--accent)" stroke-width="3" points="0,262 75,248 150,232 225,206 300,170 375,128 450,84 525,52 600,70"/><polyline fill="none" stroke="var(--info)" stroke-width="3" stroke-dasharray="8 6" points="0,270 100,258 200,240 300,222 400,206 500,196 600,190"/></svg>`;

export const TITLE = "《置身事内》读书笔记";

export const ARTICLE = `
<p>这本书把地方政府放在经济发展的中心位置来讲。读完最深的印象是：土地、财政与基建三件事是一套连在一起的机制，单看任何一件都会误判。</p>
<h2>一、土地财政</h2>
<p>分税制改革后，地方财政收入占比下降，但支出责任没有同步下降。缺口靠什么补？答案是土地出让。地方政府垄断了土地一级市场，工业用地低价招商，商住用地高价出让，用后者补贴前者。</p>
<figure><div class="img">${CHART}</div><figcaption>图 1　土地出让收入与地方本级税收走势</figcaption></figure>
<blockquote>土地出让收入不是税，却比很多税更像地方政府的「第二财政」。</blockquote>
<p>这套机制的好处是快：基础设施先修起来，人口和产业随后跟进。代价是地方财政高度依赖房地产周期。</p>
<h2>二、城投与债务</h2>
<p>城投公司是地方政府的融资平台。它以土地作抵押向银行借款，资金投向道路、园区和地铁。几个要点：</p>
<ul><li>城投的信用来自地方政府的隐性担保；</li><li>项目本身的现金流往往不足以还本付息；</li><li>债务滚动依赖土地持续升值。</li></ul>
<div class="ph"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19.44 7.85c-.48.48-1.22.6-1.82.3a1.46 1.46 0 0 0-2.05 1.33v.02c0 .58.35 1.1.88 1.33.6.27.99.88.99 1.54V14a2 2 0 0 1-2 2h-1.63c-.66 0-1.27-.39-1.54-.99a1.46 1.46 0 0 0-1.33-.88h-.02c-.58 0-1.1.35-1.33.88-.27.6-.88.99-1.54.99H6a2 2 0 0 1-2-2v-1.63c0-.66.39-1.27.99-1.54.53-.23.88-.75.88-1.33v-.02c0-.58-.35-1.1-.88-1.33A1.68 1.68 0 0 1 4 8.61V7a2 2 0 0 1 2-2h1.61c.66 0 1.27-.39 1.54-.99.23-.53.75-.88 1.33-.88h.02c.58 0 1.1.35 1.33.88.27.6.88.99 1.54.99H15a2 2 0 0 1 2 2v.18c0 .44.28.82.68 1 .6.27 1.24.13 1.76-.33z"/></svg><div><b>此内容无法在分享页显示</b>作者没有随分享发布显示这部分内容所需的插件。</div></div>
<h3>债务的规模</h3>
<p>按书中口径，地方政府显性债务加上城投的有息债务，规模与当年 GDP 相当。真正的问题不在总量，而在结构：期限短、成本高、集中在财力弱的地区。</p>
<pre>可支配财力 = 本级税收 + 转移支付 + 土地出让 + 新增债务</pre>
<h2>三、我的几点想法</h2>
<p>把地方政府看作一家「公司」有助于理解它的行为：它有收入、有成本、有融资渠道，也会为了增长而加杠杆。但它的目标函数比公司复杂，考核、民生和稳定都在里面。</p>
<p>下一步想读的是书里推荐的几篇关于分税制的论文，看看 1994 年改革前后的数据对比。</p>
`;

const icon = name => `<i data-lucide="${name}"></i>`;

/** 把正文填进 [data-content]，标题填进 [data-title]，再初始化交互。 */
export function mount() {
  document.querySelectorAll("[data-content]").forEach(el => (el.innerHTML = ARTICLE));
  document.querySelectorAll("[data-title]").forEach(el => (el.textContent = TITLE));
  document.body.insertAdjacentHTML("beforeend", MOCK_BAR);
  document.querySelector(".stage").insertAdjacentHTML("beforeend", REPORT + TOAST);
  initTheme();
  initDevice();
  initFadeScroll();
  initActions();
  lucide.createIcons();
}

function initTheme() {
  const root = document.documentElement;
  const saved = localStorage.getItem("share-mock-theme");
  root.dataset.theme =
    saved ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "cocoa" : "cream");
  syncThemeButtons();
}
function toggleTheme() {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "cocoa" ? "cream" : "cocoa";
  localStorage.setItem("share-mock-theme", root.dataset.theme);
  syncThemeButtons();
}
function syncThemeButtons() {
  const dark = document.documentElement.dataset.theme === "cocoa";
  document.querySelectorAll('[data-action="theme"]').forEach(button => {
    button.dataset.tip = dark ? "切换到浅色" : "切换到深色";
    button.setAttribute("aria-label", button.dataset.tip);
    button.innerHTML = icon(dark ? "sun" : "moon");
  });
  lucide.createIcons();
}

function initDevice() {
  const apply = device => {
    document.documentElement.classList.toggle("device-phone", device === "phone");
    document
      .querySelectorAll("[data-device]")
      .forEach(b => b.classList.toggle("on", b.dataset.device === device));
    localStorage.setItem("share-mock-device", device);
    window.dispatchEvent(new Event("resize"));
  };
  document
    .querySelectorAll("[data-device]")
    .forEach(b => b.addEventListener("click", () => apply(b.dataset.device)));
  apply(localStorage.getItem("share-mock-device") ?? "desktop");
}

/** useEdgeFade + scrollbarAutoHide 的设计稿版本：可滚方向才渐隐；悬停或滚动中显出细墨条，停 700ms 收起。 */
function initFadeScroll() {
  document.querySelectorAll(".fade-scroll").forEach(el => {
    let timer;
    const update = () => {
      el.style.setProperty("--top-on", el.scrollTop > 1 ? "1" : "0");
      el.style.setProperty(
        "--bottom-on",
        el.scrollTop + el.clientHeight < el.scrollHeight - 1 ? "1" : "0"
      );
    };
    const live = () => {
      el.classList.add("live");
      clearTimeout(timer);
      timer = setTimeout(() => !el.matches(":hover") && el.classList.remove("live"), 700);
    };
    el.addEventListener("scroll", () => {
      update();
      live();
    });
    el.addEventListener("mouseenter", live);
    el.addEventListener("mouseleave", () => el.classList.remove("live"));
    new ResizeObserver(update).observe(el);
    update();
  });
}

function initActions() {
  const overlay = document.querySelector(".overlay");
  const close = () => overlay.classList.remove("open");
  document.addEventListener("click", event => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    if (action === "theme") toggleTheme();
    if (action === "copy") showToast("链接已复制");
    if (action === "report") overlay.classList.add("open");
    if (action === "close") close();
    if (action === "submit") {
      close();
      showToast("已收到举报，我们会尽快处理");
    }
  });
  overlay.addEventListener("click", event => event.target === overlay && close());
  document.addEventListener("keydown", event => event.key === "Escape" && close());
  overlay.querySelectorAll(".radio").forEach(radio =>
    radio.addEventListener("click", () => {
      overlay.querySelectorAll(".radio").forEach(r => r.classList.toggle("on", r === radio));
    })
  );
}

let toastTimer;
function showToast(text) {
  const toast = document.querySelector(".toast");
  toast.querySelector("span").textContent = text;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 1800);
}

const REPORT = `
<div class="overlay" role="dialog" aria-modal="true" aria-label="举报这条分享">
  <div class="dialog">
    <header><span>举报这条分享</span><button class="ib" data-action="close" aria-label="关闭">${icon("x")}</button></header>
    <div class="body">
      <div class="field"><div style="color:var(--ink-2);margin-bottom:6px">举报原因</div>
        <div class="radios">
          <div class="radio on"><i></i>侵犯版权或他人权利</div>
          <div class="radio"><i></i>违法或有害内容</div>
          <div class="radio"><i></i>垃圾信息或诈骗</div>
          <div class="radio"><i></i>其他</div>
        </div>
      </div>
      <label class="field">补充说明（可选）<textarea rows="3" placeholder="例如原作品链接"></textarea></label>
      <label class="field">联系邮箱（可选，用于回复处理结果）<input type="email" /></label>
    </div>
    <footer><button class="btn" data-action="close">取消</button><button class="btn primary" data-action="submit">提交</button></footer>
  </div>
</div>`;

const TOAST = `<div class="toast" role="status">${icon("check")}<span></span></div>`;

const PAGES = [
  ["a.html", "A 整张纸"],
  ["b.html", "B 桌上一页"],
  ["c.html", "C 底部胶囊"],
];
const here = location.pathname.split("/").pop() || "index.html";
const MOCK_BAR = `
<nav class="mock-bar">
  ${PAGES.map(([href, label]) => `<a href="${href}" class="${href === here ? "on" : ""}">${label}</a>`).join("")}
  <span class="sep"></span>
  <button data-device="desktop">桌面</button><button data-device="phone">手机</button>
</nav>`;

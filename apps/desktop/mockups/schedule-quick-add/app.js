// 日程页顶部快速添加 · 交互样稿（解析规则是 utils/quickDateTime 的简化版，仅供演示）
const TODAY = new Date(2026, 10, 30); // 周一
const DAY = 86400000;
const CALS = [
  { id: 1, title: "工作", c: "#5c7d99" },
  { id: 2, title: "生活", c: "#61795f" },
  { id: 3, title: "家庭", c: "#b0564d" },
  { id: 4, title: "学习", c: "#8a7aa6" },
];
const WD = "日一二三四五六";
const base = [
  { d: 0, s: 600, e: 660, t: "周会", cal: 1 },
  { d: 1, s: 840, e: 930, t: "设计评审", cal: 1 },
  { d: 2, s: 720, e: 780, t: "午饭 · 老王", cal: 2 },
  { d: 3, s: 570, e: 690, t: "客户访谈", cal: 1 },
  { d: 4, s: 1140, e: 1230, t: "读书会", cal: 4 },
  { d: 5, allDay: true, t: "爬山", cal: 3 },
];
const H0 = 8,
  H1 = 21,
  PX = 40 / 60;
const ic = (n, s = "") => `<i data-lucide="${n}" ${s}></i>`;
const icons = () => window.lucide?.createIcons();
const fmtM = m =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const md = d => `${d.getMonth() + 1}月${d.getDate()}日`;
const addD = (d, n) => new Date(d.getTime() + n * DAY);

function dayWord(d) {
  const diff = Math.round((d - TODAY) / DAY);
  const w = `周${WD[d.getDay()]}`;
  if (diff === 0) return `今天 ${w}`;
  if (diff === 1) return `明天 ${w}`;
  if (diff === 2) return `后天 ${w}`;
  return `${md(d)} ${w}`;
}

function parse(input, baseDate) {
  let s = ` ${input} `;
  const h = {};
  let cal = null;
  const tag = s.match(/[#＃](\S+)/);
  if (tag) {
    const f = CALS.find(c => c.title === tag[1]) ?? CALS.find(c => c.title.startsWith(tag[1]));
    if (f) {
      cal = f;
      s = s.replace(tag[0], " ");
    }
  }
  let date = null;
  const cn = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
  let m;
  if ((m = s.match(/大后天|后天|明天|今天/))) {
    date = addD(TODAY, { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[m[0]]);
  } else if ((m = s.match(/(下)?(?:周|星期)([一二三四五六日天])/))) {
    const t = cn[m[2]],
      cur = (TODAY.getDay() + 6) % 7,
      tgt = (t + 6) % 7;
    let off = tgt - cur + (m[1] ? 7 : 0);
    if (!m[1] && off < 0) off += 7;
    date = addD(TODAY, off);
  } else if ((m = s.match(/(\d{1,2})月(\d{1,2})[日号]/))) {
    date = new Date(2026, +m[1] - 1, +m[2]);
  }
  if (m && date) {
    h.date = m[0];
    s = s.replace(m[0], " ");
  }
  let st = null,
    et = null;
  if ((m = s.match(/(\d{1,2})[:：](\d{2})\s*[-–~到]\s*(\d{1,2})[:：](\d{2})/))) {
    st = +m[1] * 60 + +m[2];
    et = +m[3] * 60 + +m[4];
  } else if ((m = s.match(/(\d{1,2})[:：](\d{2})/))) {
    st = +m[1] * 60 + +m[2];
  } else if ((m = s.match(/(上午|下午|晚上|中午)?\s*(\d{1,2})\s*点(半)?/))) {
    let hr = +m[2];
    if (m[1] && /下午|晚上/.test(m[1]) && hr < 12) hr += 12;
    else if (!m[1] && hr >= 1 && hr <= 6) hr += 12;
    st = hr * 60 + (m[3] ? 30 : 0);
  }
  if (st !== null) {
    h.time = m[0];
    s = s.replace(m[0], " ");
  }
  s = s.replace(/全天/, " ");
  if (st !== null && (et === null || et <= st)) et = Math.min(st + 60, 1439);
  return { title: s.replace(/\s+/g, " ").trim(), date: date ?? baseDate, st, et, cal, hints: h };
}

function header(inline) {
  return `
    <button class="ttl">2026年11月 <small>W49</small>${ic("chevron-down")}</button>
    <span class="ib">${ic("chevron-left")}</span><span class="ib">${ic("chevron-right")}</span>
    <span class="btn">今天</span>
    ${inline ? `<div class="qa inline" id="qa-b"><div class="line">${ic("sparkles")}<input placeholder="快速添加日程…" /><span class="enter"></span></div><div class="parsed"></div></div>` : ""}
    <span style="flex:1"></span>
    <span class="seg"><span class="on">周</span><span>月</span><span>议程</span></span>
    <span class="btn ghost">${ic("list-todo")}待安排</span>
    <span class="btn ghost">${ic("calendar-days")}今天 · 3 项</span>
    <span class="btn primary">${ic("plus")}新建</span>`;
}

const chips = () =>
  CALS.map(
    c => `<span class="cchip"><span class="dot" style="--c:${c.c}"></span>${c.title}</span>`
  ).join("") + `<span class="ib">${ic("sliders-horizontal")}</span>`;

function week(events, weekStart, ghost) {
  const days = [...Array(7)].map((_, i) => addD(weekStart, i));
  const idx = e => Math.round((e.date - weekStart) / DAY);
  const all = [...events, ...(ghost ? [{ ...ghost, ghost: true }] : [])].filter(
    e => idx(e) >= 0 && idx(e) < 7
  );
  let html =
    `<div></div>` +
    days
      .map(
        d =>
          `<div class="dh ${+d === +TODAY ? "today" : ""}">周${WD[d.getDay()]} <b>${d.getDate()}</b></div>`
      )
      .join("");
  html +=
    `<div class="adl">全天</div>` +
    days
      .map(
        (d, i) =>
          `<div class="ad">${all
            .filter(e => e.allDay && idx(e) === i)
            .map(
              e =>
                `<div class="ade ${e.ghost ? "ghost-ev" : ""} ${e.flash ? "flash" : ""}" style="--c:${e.cal.c}">${e.t || "（未命名）"}</div>`
            )
            .join("")}</div>`
      )
      .join("");
  html += `<div class="hours">${[...Array(H1 - H0)].map((_, i) => `<div>${H0 + i}:00</div>`).join("")}</div>`;
  html += days
    .map(
      (d, i) =>
        `<div class="col ${+d === +TODAY ? "today" : ""}" style="height:${(H1 - H0) * 40}px">${all
          .filter(e => !e.allDay && idx(e) === i)
          .map(e => {
            const top = Math.max(0, (e.s - H0 * 60) * PX),
              hgt = Math.max(20, (e.e - e.s) * PX - 2);
            return `<div class="ev ${e.ghost ? "ghost-ev" : ""} ${e.flash ? "flash" : ""}" style="--c:${e.cal.c};top:${top}px;height:${hgt}px">${e.t || "（未命名）"}<small>${fmtM(e.s)}–${fmtM(e.e)}</small></div>`;
          })
          .join("")}</div>`
    )
    .join("");
  return html;
}

function parsedRow(p, cal, explicitCal, weekStart, compact) {
  const allDay = p.st === null;
  const out = p.date < weekStart || p.date >= addD(weekStart, 7);
  const when = `${dayWord(p.date)} ${allDay ? "全天" : `${fmtM(p.st)}–${fmtM(p.et)}`}`;
  let html = `识别为
    <span class="tok ${allDay ? "allday" : "when"}">${ic(allDay ? "sun" : "clock")}<span class="${out ? "far" : ""}">${when}</span></span>
    <span class="tok cal ${explicitCal ? "" : "auto"}" style="--c:${cal.c}" title="${explicitCal ? "" : "默认日历"}"><span class="dot" style="--c:${cal.c}"></span>${cal.title}</span>
    <span style="margin-left:6px">标题：<b>${p.title || "（空）"}</b></span>`;
  if (!p.title) html += `<span class="tok warn">${ic("alert-circle")}还没写标题</span>`;
  if (out)
    html += `<span style="flex-basis:100%;padding-top:2px">回车后跳到 ${md(p.date)} 所在周</span>`;
  if (compact)
    html += `<div class="pop-foot"><span>日历 <b>${cal.title}</b> · Tab 切换</span><span>回车添加 · Esc 清空</span></div>`;
  return html;
}

function mount(root, qa, { compact }) {
  let weekStart = TODAY,
    events = base.map(e => ({ ...e, date: addD(TODAY, e.d), cal: CALS.find(c => c.id === e.cal) }));
  let manualCal = null,
    lastCal = CALS[0];
  const input = qa.querySelector("input"),
    row = qa.querySelector(".parsed"),
    enter = qa.querySelector(".enter");
  const calTool = qa.querySelector("[data-cal-tool]");
  const weekEl = root.querySelector("[data-week]"),
    toast = root.querySelector(".toast");
  const current = () => (input.value.trim() ? parse(input.value, TODAY) : null);

  function render() {
    const p = current();
    const cal = p?.cal ?? manualCal ?? lastCal;
    if (calTool) {
      calTool.querySelector(".dot").style.setProperty("--c", (p?.cal ?? manualCal ?? lastCal).c);
      calTool.querySelector(".nm").textContent = (p?.cal ?? manualCal ?? lastCal).title;
    }
    enter.innerHTML = p
      ? `回车添加 <span class="kbd">⏎</span>`
      : compact
        ? ""
        : `<span class="kbd">⌘/</span>`;
    row.innerHTML = p ? parsedRow(p, cal, Boolean(p.cal || manualCal), weekStart, compact) : "";
    row.style.display = p ? "" : "none";
    const ghost =
      p && p.title
        ? { t: p.title, date: p.date, s: p.st, e: p.et, allDay: p.st === null, cal }
        : null;
    weekEl.innerHTML = week(events, weekStart, ghost);
    icons();
  }

  input.addEventListener("input", render);
  input.addEventListener("keydown", e => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      input.value = "";
      render();
    }
    if (e.key === "Tab" && compact && current()) {
      e.preventDefault();
      manualCal = CALS[(CALS.indexOf(manualCal ?? lastCal) + 1) % CALS.length];
      render();
    }
    if (e.key !== "Enter") return;
    const p = current();
    if (!p?.title) return;
    const cal = p.cal ?? manualCal ?? lastCal;
    events.forEach(x => (x.flash = false));
    events.push({
      t: p.title,
      date: p.date,
      s: p.st,
      e: p.et,
      allDay: p.st === null,
      cal,
      flash: true,
    });
    lastCal = cal;
    manualCal = null;
    const off = Math.floor((p.date - TODAY) / DAY / 7);
    weekStart = addD(TODAY, off * 7);
    input.value = "";
    render();
    toast.innerHTML = `已添加到 ${md(p.date)} · ${cal.title}<a>打开</a>`;
    toast.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toast.classList.remove("show"), 2600);
  });
  calTool?.addEventListener("click", () => {
    manualCal = CALS[(CALS.indexOf(manualCal ?? lastCal) + 1) % CALS.length];
    render();
    input.focus();
  });
  return {
    set(v) {
      input.value = v;
      input.focus();
      render();
    },
  };
}

function states() {
  const box = (
    cap,
    value,
    parsed,
    extra = ""
  ) => `<div class="state"><span class="cap">${cap}</span>
    <div class="qa" style="${extra}"><div class="line">${ic("sparkles")}<input value="${value}" placeholder="添加日程：试试「明天 3 点 评审 #工作」" ${value === null ? "disabled" : ""}/>${parsed.tool ?? ""}<span class="enter">${parsed.enter ?? ""}</span></div>${parsed.row ? `<div class="parsed">${parsed.row}</div>` : ""}</div></div>`;
  const cal = CALS[0];
  document.getElementById("states").innerHTML = [
    box("空闲", "", { enter: `<span class="kbd">⌘/</span>` }),
    box("没写标题：回车不创建，提示补标题", "明天 3 点 #工作", {
      enter: `回车添加 <span class="kbd">⏎</span>`,
      row: parsedRow({ title: "", date: addD(TODAY, 1), st: 900, et: 960, cal }, cal, true, TODAY),
    }),
    box("#标签匹配不到日历：原样留在标题里，用默认日历", "明天 午饭 #朋友", {
      enter: `回车添加 <span class="kbd">⏎</span>`,
      row: parsedRow(
        { title: "午饭 #朋友", date: addD(TODAY, 1), st: null, cal: null },
        cal,
        false,
        TODAY
      ),
    }),
    box(
      "没有可写日历：输入禁用，引导新建",
      "",
      {
        tool: `<button class="btn" style="height:26px">${ic("plus")}新建日历</button>`,
      },
      "opacity:.9"
    ),
  ].join("");
  const last = document.querySelectorAll("#states .state")[3].querySelector("input");
  last.disabled = true;
  last.placeholder = "先新建一个日历，再添加日程";
}

document
  .querySelectorAll("[data-hdr]")
  .forEach(el => (el.innerHTML = header(el.hasAttribute("data-inline"))));
document.querySelectorAll("[data-chips]").forEach(el => (el.innerHTML = chips()));
const a = mount(document.getElementById("paper-a"), document.getElementById("qa-a"), {
  compact: false,
});
const b = mount(document.getElementById("paper-b"), document.getElementById("qa-b"), {
  compact: true,
});
a.set("");
b.set("");
document.activeElement?.blur();
document
  .querySelectorAll("[data-try]")
  .forEach(btn =>
    btn.addEventListener("click", () => (btn.dataset.try === "a" ? a : b).set(btn.textContent))
  );
states();
icons();
document.querySelectorAll("[data-theme-btn]").forEach(btn =>
  btn.addEventListener("click", () => {
    document.documentElement.dataset.theme = btn.dataset.themeBtn;
    document.querySelectorAll("[data-theme-btn]").forEach(x => x.classList.toggle("on", x === btn));
  })
);

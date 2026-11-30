import { appWindow, cardsPaper, dialog, icon, seg, arrow } from "./parts.js";

const lockedRoute = `${seg("来源", "读书笔记", { locked: true })}<span class="fmt muted">Obsidian</span>${arrow}${seg("导入到", "新项目「读书笔记」", { locked: true })}`;

const phase = (state, name, count = "", bar = 0, cur = "") => `
  <div class="ph ${state}"><span class="dot">${state === "done" ? icon("check", 11) : ""}</span>
    <span class="nm">${name}</span><span class="ct num">${count}</span>
    ${state === "active" && bar ? `<div class="bar" role="progressbar" aria-valuenow="${bar}" aria-valuemin="0" aria-valuemax="100" aria-label="${name}"><i style="width:${bar}%"></i></div>` : ""}
    ${cur ? `<span class="cur">${cur}</span>` : ""}</div>`;

const runBody = `
  <div class="run">
    <div class="phases" aria-live="polite">
      ${phase("done", "保存附件", "386 / 386")}
      ${phase("active", "创建笔记", "9,214 / 21,812", 42, "正在写入：2023 / 方法 / 卡片盒笔记法")}
      ${phase("pending", "连接笔记之间的链接", "等待")}
      ${phase("pending", "导入表格", "等待")}
    </div>
    <div class="tally"><span class="cap">已经写入资料库</span><span class="big num">9,214 篇</span>
      <hr><div class="ln"><span>附件</span><span class="num">386 个</span></div>
      <div class="ln"><span>提醒</span><span class="num">12 条</span></div>
      <hr><span class="cap">停止后，已经写入的内容会保留，可以之后整批撤销。导入期间请保持窗口打开。</span></div>
  </div>`;

const resultFacts = items =>
  `<div class="facts">${items.map(([v, k]) => `<div><span class="v num">${v}</span><span class="k">${k}</span></div>`).join("")}</div>`;

const notes = `
  <div class="notes">
    <div class="ngrp"><button aria-expanded="true">${icon("down", 13)}<b>附件找不到</b><span class="c num">2 篇 · 4 个</span></button>
      <div class="items"><div><span class="mono">2024/《思考，快与慢》摘录</span>：assets/fig-3.png、assets/fig-4.png</div><div><span class="mono">2022/周记/旧版周记 14</span>：scan-01.jpg</div></div></div>
    <div class="ngrp"><button aria-expanded="false">${icon("right", 13)}<b>链接找不到目标，保留为普通文字</b><span class="c num">5 篇 · 31 处</span></button></div>
    <div class="ngrp"><button aria-expanded="false">${icon("right", 13)}<b>格式转换</b><span class="c num">6 篇</span></button></div>
  </div>`;

const resultDialog = ({
  badge,
  heading,
  sub,
  facts,
  body = "",
  impact = "",
  foot,
  route = lockedRoute,
  title = "导入笔记",
}) =>
  dialog({
    title,
    route,
    body: `<div class="res"><div class="verdict"><span class="badge ${badge}">${icon(badge === "ok" ? "check" : badge === "warn" ? "info" : "alert", 18)}</span>
      <div><h4>${heading}</h4><p>${sub}</p></div></div>${resultFacts(facts)}${body}</div>`,
    impact,
    foot,
  });

const stdFoot = (undo = true) =>
  `${undo ? `<button class="btn ghost sm" data-go="undo-confirm">${icon("undo", 14)}撤销这次导入</button>` : ""}<span style="flex:1"></span><button class="btn secondary sm">关闭</button><button class="btn primary sm">打开项目</button>`;

export const runScenes = {
  running: {
    title: "导入中",
    notes: [
      "阶段只列这次真的会经过的：没有附件就没有「保存附件」，没选表格就没有「导入表格」。名字用用户的话：保存附件 / 创建笔记 / 连接笔记之间的链接 / 导入表格。",
      "每个阶段的计数来自 onProgress 的真实 done / total；当前阶段显示条和正在处理的标题；未开始的写「等待」。",
      "右边「已经写入资料库」实时累计（onCommit 回执数），让用户在停止前就知道停止意味着什么。",
      "窗口锁定：没有 ×，Esc 和遮罩不关闭，标题行写「导入进行中，窗口暂时不能关闭」。不提供后台运行、最小化继续。唯一动作「停止」。",
      "语言切换、主题切换不打断任务（已有测试锁定）。切换资料库会使导入停止，结果页说明原因。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: lockedRoute,
          body: runBody,
          locked: true,
          foot: `<span style="flex:1"></span><button class="btn secondary sm" data-go="stop-confirm">${icon("stop", 13)}停止</button>`,
        }),
      }),
  },
  "stop-confirm": {
    title: "确认停止",
    notes: [
      "停止和撤销是两件事：确认框明说<b>已经写入的 9,214 篇会保留</b>，不会回滚；需要去掉它们，之后用「撤销这次导入」。",
      "确认按钮叫「停止导入」，次按钮「继续导入」，默认焦点在「继续导入」。确认后当前写入完成即停，按钮显示「正在停止…」。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: lockedRoute,
          body: runBody,
          locked: true,
          foot: `<span style="flex:1"></span><button class="btn secondary sm">${icon("stop", 13)}停止</button>`,
          extra: `<div class="stacked"><div class="confirm" role="alertdialog"><h3>停止导入？</h3>
            <p>已经写入的 <b class="num">9,214</b> 篇会留在资料库里，剩下的 <span class="num">12,598</span> 篇不再导入。</p>
            <p class="imp">停止不会删除已导入的内容。需要删除时，在结果页或导入记录里撤销这次导入。</p>
            <div class="foot"><button class="btn secondary sm">继续导入</button><button class="btn primary sm" data-go="result-stopped">停止导入</button></div></div></div>`,
        }),
      }),
  },
  "result-ok": {
    title: "结果：全部完成",
    notes: [
      "结论一句话 + 关键数字。主按钮按去向定位：打开项目 / 查看文章 / 查看卡片；导入到已有项目时打开该项目并定位到目标文档。",
      "提醒按类型分组折叠，每组写影响；超过 100 条时组内分页（沿用现在的 100 条一页）。",
      "撤销放在应答区左侧的次要位置，点后进入确认。底部影响行提示记录可在设置里找到。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: resultDialog({
          badge: "ok",
          heading: "已导入 21,812 篇到新项目「读书笔记」",
          sub: "有 12 条提醒，不影响正文，可以之后再处理。",
          facts: [
            ["21,812", "篇笔记"],
            ["386", "个附件"],
            ["4,089", "处链接"],
            ["2", "张表格"],
          ],
          body: notes,
          impact: "这次导入记在 设置 › 导入与导出",
          foot: stdFoot(),
        }),
      }),
  },
  "result-stopped": {
    title: "结果：已停止",
    notes: [
      "标题写清停在哪里：「已停止。导入了 9,214 / 21,812 篇」。说明已导入部分保留、链接只连到了已导入的笔记。",
      "两个后续：<b>撤销这次导入</b>（删除已导入的部分），或<b>打开项目</b>看已导入的内容。不提供“继续导入剩下的”，因为没有断点续传；重新导入会再次创建已导入的那部分，所以不放这个按钮。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: resultDialog({
          badge: "warn",
          heading: "已停止，导入了 9,214 / 21,812 篇",
          sub: "已导入的笔记保留在新项目「读书笔记」里。还没导入的笔记之间的链接不会建立。",
          facts: [
            ["9,214", "篇笔记"],
            ["386", "个附件"],
            ["0", "处链接"],
            ["0", "张表格"],
          ],
          impact: "这次导入记在 设置 › 导入与导出，标为「已停止」",
          foot: stdFoot(),
        }),
      }),
  },
  "result-failed": {
    title: "结果：中途出错",
    notes: [
      "有部分内容已写入时，结论先说保住了什么，再说原因和怎么办。错误原文放在可展开的「详情」里，可复制。",
      "资料库切换、连接变化这类原因单独写人话：「切换了资料库，导入已停止」。",
      "恢复动作：撤销已导入的部分 → 修正问题 → 重新导入。按钮「重新导入」会回到检查页重新扫描同一来源（在线来源需重新填令牌），提示先撤销以免重复。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: resultDialog({
          badge: "danger",
          heading: "导入中断，已导入 5,630 / 21,812 篇",
          sub: "已导入的部分保留在新项目「读书笔记」里，可以撤销。",
          facts: [
            ["5,630", "篇笔记"],
            ["386", "个附件"],
            ["0", "处链接"],
          ],
          body: `<div class="errbox"><b>附件「scan-2021.pdf」在检查后被修改了</b>
            <div class="ink2">为保证导入内容和检查时一致，导入已停止。如需重新导入，建议先撤销这次导入，避免同一批笔记出现两份。</div>
            <details style="margin-top:6px"><summary class="muted" style="cursor:pointer;font-size:12px">详情</summary><span class="mono">来源资源版本已变化，请重新扫描：2021/scan-2021.pdf</span></details></div>`,
          impact: "这次导入记在 设置 › 导入与导出，标为「未完成」",
          foot: `<button class="btn ghost sm" data-go="undo-confirm">${icon("undo", 14)}撤销这次导入</button><span style="flex:1"></span><button class="btn secondary sm" data-go="scanning-local">重新导入…</button><button class="btn primary sm">打开项目</button>`,
        }),
      }),
  },
  "result-nothing": {
    title: "结果：什么都没写入",
    notes: [
      "第一次写入前就失败时没有导入记录、没有撤销按钮；主动作是「返回检查」，计划已失效所以会重新扫描。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: resultDialog({
          badge: "danger",
          heading: "没有导入任何内容",
          sub: "资料库还没准备好，导入没有开始。资料库里没有任何改动。",
          facts: [],
          foot: `<span style="flex:1"></span><button class="btn secondary sm">关闭</button><button class="btn primary sm" data-go="scanning-local">重新检查并导入</button>`,
        }),
      }),
  },
  "undo-confirm": {
    title: "确认撤销",
    notes: [
      "确认框用清单写清删什么、留什么：<b>删除</b> 新项目及其 21,812 篇笔记、2 个数据库，<b>也会删除导入后在这些笔记里做的修改</b>；<b>保留</b> 已保存的附件文件。",
      "导入到已有项目时写「删除放进「论文 › 第 3 章」的 N 篇，项目本身和原有文档不受影响」。",
      "按钮「撤销导入」为危险色；撤销进行中显示「正在撤销 3,200 / 21,814」，同样锁定窗口。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: resultDialog({
          badge: "ok",
          heading: "已导入 21,812 篇到新项目「读书笔记」",
          sub: "",
          facts: [
            ["21,812", "篇笔记"],
            ["386", "个附件"],
          ],
          foot: stdFoot(),
        }).replace(
          "</section>",
          `</section><div class="stacked"><div class="confirm" role="alertdialog"><h3>撤销这次导入？</h3>
            <p>会删除：</p><ul><li>新项目「读书笔记」和其中 <span class="num">21,812</span> 篇笔记</li><li>导入的 2 个数据库</li><li>导入后在这些内容里做的修改</li></ul>
            <p class="imp">已保存的附件文件会保留。撤销后不能恢复。</p>
            <div class="foot"><button class="btn secondary sm">取消</button><button class="btn danger sm" data-go="undo-partial">撤销导入</button></div></div></div>`
        ),
      }),
  },
};

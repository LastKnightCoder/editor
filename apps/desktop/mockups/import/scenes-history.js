import { appWindow, icon } from "./parts.js";
import { settingsPage } from "./scenes-entry.js";

const recordDialog = ({ heading, sub, facts, body, foot, pill = "" }) => `
  <div class="stacked"><section class="dlg compact" role="dialog" aria-label="导入记录" style="width:620px">
    <header class="dlg-head"><h3>导入记录</h3><button class="x" aria-label="关闭">${icon("x")}</button></header>
    <div class="route"><span class="seg"><span class="t">${heading}</span></span>${pill}</div>
    <div class="dlg-body"><div class="res" style="padding-top:0">
      <p class="ink2">${sub}</p>
      <div class="facts" style="padding-left:0">${facts.map(([v, k]) => `<div><span class="v num">${v}</span><span class="k">${k}</span></div>`).join("")}</div>
      ${body}</div></div>
    <footer class="dlg-foot">${foot}</footer></section></div>`;

export const historyScenes = {
  "history-detail": {
    title: "导入记录详情",
    notes: [
      "从设置的「详情」打开，回答三件事：<b>这次导入了什么、留下了哪些提醒、能不能撤销</b>。",
      "只显示记录里真的有的信息：时间、来源名（在线来源显示公开地址，不含令牌）、格式、去向、数量、状态。",
      "「定位」打开导入建出的项目，或跳到卡片 / 文章列表（列表页没有按批次筛选，所以不承诺“只看这一批”）。",
      "记录不属于当前资料库时不会出现在列表里；旧记录缺少可核验身份时撤销按钮禁用，并说明「这条记录太旧，不能自动撤销，可以手动删除」。",
    ],
    html: () =>
      appWindow({
        active: "首页",
        over: settingsPage({
          over: recordDialog({
            heading: "读书笔记 → 新项目「读书笔记」",
            sub: "今天 14:20 · Obsidian · 来自 D:\\Notes\\读书笔记",
            facts: [
              ["1,204", "篇笔记"],
              ["386", "个附件"],
              ["903", "处链接"],
              ["12", "条提醒"],
            ],
            body: `<div class="notes" style="padding-left:0">
              <div class="ngrp"><button aria-expanded="false">${icon("right", 13)}<b>附件找不到</b><span class="c num">2 篇 · 4 个</span></button></div>
              <div class="ngrp"><button aria-expanded="false">${icon("right", 13)}<b>链接找不到目标，保留为普通文字</b><span class="c num">8 处</span></button></div></div>`,
            foot: `<button class="btn ghost sm" data-go="undo-confirm" style="margin-right:auto">${icon("undo", 14)}撤销这次导入</button><button class="btn secondary sm">关闭</button><button class="btn primary sm">打开项目</button>`,
          }),
        }),
      }),
  },
  "undo-partial": {
    title: "撤销没有全部完成",
    notes: [
      "撤销逐项删除；有失败项时不显示“已撤销”。结果写明 <b>已删除 21,811 项，还有 3 项没删掉</b> 和第一条原因。",
      "记录保留，状态变成「撤销未完成」，只剩没删掉的 3 项；主按钮「再次撤销」只处理这 3 项。",
      "失败原因常见的是资料库切换或连接变化，按人话改写；原文放进详情。",
    ],
    html: () =>
      appWindow({
        active: "首页",
        over: settingsPage({
          over: recordDialog({
            heading: "Keep Takeout → 文章",
            pill: `<span class="pill danger">撤销未完成</span>`,
            sub: "11月26日 09:12 · Google Keep",
            facts: [
              ["2,148", "项已删除"],
              ["3", "项未能删除"],
            ],
            body: `<div class="callout danger">${icon("alert", 15)}<div><b>还有 3 项没删掉</b>
              <div class="ink2">撤销时资料库连接发生了变化。这 3 项仍在资料库里，导入记录保留着它们，可以再次撤销。</div>
              <details style="margin-top:6px"><summary class="muted" style="cursor:pointer;font-size:12px">详情</summary><span class="mono">资料库连接已变化</span></details></div></div>
              <p class="imp muted" style="font-size:12px">已保存的附件文件会保留。</p>`,
            foot: `<span style="flex:1"></span><button class="btn secondary sm">关闭</button><button class="btn danger sm">再次撤销 3 项</button>`,
          }),
        }),
      }),
  },
  "undo-running": {
    title: "撤销进行中",
    notes: [
      "撤销有真实计数（逐页回执），显示「正在撤销 3,200 / 21,814 项」；窗口锁定，不可关闭。完成后 toast「已撤销这次导入」并回到记录列表。",
    ],
    html: () =>
      appWindow({
        active: "首页",
        over: settingsPage({
          over: recordDialog({
            heading: "读书笔记 → 新项目「读书笔记」",
            sub: "正在撤销，完成前请保持窗口打开",
            facts: [["3,200 / 21,814", "项已删除"]],
            body: `<div style="height:4px;border-radius:999px;background:var(--tau-bg-track);overflow:hidden"><i style="display:block;height:100%;width:15%;background:var(--tau-danger);border-radius:999px"></i></div>`,
            foot: `<span class="impact" style="margin-right:auto">撤销进行中，窗口暂时不能关闭</span>`,
          }),
        }),
      }),
  },
};

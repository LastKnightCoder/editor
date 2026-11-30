import { appWindow, cardsPaper, dialog, icon, seg, arrow, check } from "./parts.js";

const formats = [
  ["Markdown", "文件、文件夹或 ZIP"],
  ["Obsidian", "笔记库文件夹"],
  ["Logseq", "含 pages、journals"],
  ["Notion", "Markdown+CSV 或 HTML 导出"],
  ["Evernote", ".enex"],
  ["Google Keep", "Takeout"],
  ["Bear", ".bear2bk 或备份文件夹"],
  ["Apple Notes", "备份或 NoteStore"],
  ["Apple Journal", "完整导出目录"],
  ["OneNote", ".one / .onepkg"],
  ["Roam Research", "JSON 图谱"],
  ["Samsung Notes", ".sdocx"],
  ["Tomboy / Gnote", ".note"],
  ["TextBundle", "包或 TextPack"],
  ["HTML、TXT、CSV", "单个文件"],
  ["（插件提供的格式）", "启用后出现在这里，标注「插件」"],
];

const sourceBody = ({ hot = false } = {}) => `
  <div class="src">
    <div class="drop${hot ? " hot" : ""}">
      ${icon("import", 26)}
      <div><div class="big">${hot ? "松开开始检查" : "把笔记文件夹、ZIP 或文件拖到这里"}</div>
      <div class="muted">先只读检查，确认内容和去向后才会写入资料库</div></div>
      <div class="acts">
        <button class="btn secondary">${icon("folder", 14)}选择文件夹…</button>
        <button class="btn secondary">${icon("file", 14)}选择文件或 ZIP…</button>
      </div>
    </div>
    <div>
      <div class="sectitle">从在线服务读取</div>
      <div class="rows">
        <button class="row" data-go="online-form"><span class="logo">A</span><span><div class="ttl">Airtable</div><div class="desc">读取一个 Base 里的表和记录</div></span><span class="end">${icon("right")}</span></button>
        <button class="row" data-go="online-notion"><span class="logo">N</span><span><div class="ttl">Notion</div><div class="desc">读取一个页面或数据库及其子页面</div></span><span class="end">${icon("right")}</span></button>
      </div>
    </div>
    <details open><summary class="sectitle" style="cursor:pointer">能识别的格式 <span class="muted">自动识别，识别错了可以在检查时更换</span></summary>
      <ul class="fmtlist">${formats.map(([name, hint]) => `<li>${name} <span class="muted">${hint}</span></li>`).join("")}</ul>
      <div class="muted" style="padding:6px 10px 0;font-size:12px">需要别的格式？可以在 <button class="link">插件中心</button> 安装导入插件，启用后出现在这里。</div>
    </details>
  </div>`;

export const sourceScenes = {
  "source-empty": {
    title: "选择来源",
    notes: [
      "第一屏只回答「从哪里来」。本地来源一个拖放区 + 两个按钮（文件夹 / 文件或 ZIP，ZIP 走文件选择即可，不再单列）。",
      "在线来源是两行列表，点进去才出现表单，不和本地按钮同权重并排。",
      "格式不再是一排同权重 chips：这里只是一份可折叠的「能识别的格式」清单，来自已注册的导入器（插件导入器标「插件」）；实际格式在扫描后自动识别。",
      "去向不在这一屏问：选完来源直接扫描，扫描后在检查页旁边选去向，因为去向的效果要配合真实内容才看得懂。",
      "页面入口锁定去向时，标题下路线句显示「导入到 卡片 🔒」。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("导入到", "卡片", { locked: true })}`,
          body: sourceBody(),
          impact: "扫描只读取来源，不会写入资料库",
          foot: `<button class="btn secondary sm">取消</button>`,
        }),
      }),
  },
  "online-form": {
    title: "连接 Airtable",
    notes: [
      "表单左边填写，右边是取得令牌的步骤和所需权限，权限名用代码样式方便对照复制。",
      "令牌输入框是密码框，旁边可切换显示；底部固定一句隐私说明：只在这次导入中使用，关闭窗口即清除。",
      "主按钮叫「连接并检查」，与本地来源进入同一个检查页。「返回」回到来源选择，清空令牌。",
      "来源链接即时校验格式（沿用 parseOnlineImportRequest 的规则），错误写在字段下方。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          title: "连接 Airtable",
          body: `<div class="conn">
            <form>
              <label class="field"><span>Base 链接或 ID</span><div class="input focus">https://airtable.com/appX8f2kQ9rT1mZ0/tbl…</div></label>
              <label class="field"><span>个人访问令牌</span><div class="input">••••••••••••••••••••••<span style="margin-left:auto" class="muted">${icon("eye", 14)}</span></div></label>
              <div class="callout info">${icon("lock", 14)}<span>令牌只在这次导入中使用，不保存到设置、导入记录或日志。关闭导入窗口后需要重新填写。</span></div>
              <div class="muted" style="font-size:12px">只读取 Airtable，不会修改它。迁入的是读取那一刻的数据，之后不会同步。</div>
            </form>
            <aside class="help"><b style="color:var(--tau-ink-1)">取得令牌</b>
              <ol><li>在 Airtable 的开发者中心创建个人访问令牌</li>
              <li>授予 <code>schema.bases:read</code> 和 <code>data.records:read</code></li>
              <li>在「访问范围」中加入要迁入的 Base</li></ol>
              <div>会读取这个 Base 中令牌能访问的全部表。</div>
            </aside>
          </div>`,
          foot: `<button class="btn ghost sm" style="margin-right:auto" data-go="source-empty">返回</button><button class="btn primary sm" data-go="scanning-online">连接并检查</button>`,
        }),
      }),
  },
  "online-notion": {
    title: "连接 Notion",
    notes: [
      "与 Airtable 同一结构，只有字段名与帮助步骤不同；Notion 需要在页面里把来源共享给连接，这一步最容易漏，单独成一步写清。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          title: "连接 Notion",
          body: `<div class="conn">
            <form>
              <label class="field"><span>页面或数据库链接</span><div class="input"><span class="ph">https://www.notion.so/…</span></div></label>
              <label class="field"><span>集成令牌</span><div class="input"><span class="ph">ntn_…</span></div></label>
              <div class="callout info">${icon("lock", 14)}<span>令牌只在这次导入中使用，不保存到设置、导入记录或日志。关闭导入窗口后需要重新填写。</span></div>
            </form>
            <aside class="help"><b style="color:var(--tau-ink-1)">取得令牌</b>
              <ol><li>在 Notion 的集成页面新建内部集成，勾选「读取内容」</li>
              <li>复制集成令牌</li>
              <li><b>在要迁入的页面菜单 › 连接 中加入这个集成</b>，否则读不到内容</li></ol>
              <div>会读取这个页面下集成能访问的子页面和数据库。</div>
            </aside>
          </div>`,
          foot: `<button class="btn ghost sm" style="margin-right:auto" data-go="source-empty">返回</button><button class="btn primary sm" disabled>连接并检查</button>`,
        }),
      }),
  },
  "online-error": {
    title: "连接失败",
    notes: [
      "失败留在表单页，令牌不清空，方便改完重试；错误按原因分别给出恢复动作：",
      "<b>令牌无效或过期</b>（401）→ 重新生成令牌；<b>没有权限</b>（403）→ 检查权限和访问范围；<b>限流且等待过长</b> → 稍后重试；<b>网络问题</b> → 检查网络后重试。原始错误文字折叠在「详情」里。",
      "错误发生在扫描中途时，同样回到这里，已读取的临时数据已随来源会话关闭清理。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          title: "连接 Airtable",
          body: `<div class="conn">
            <form>
              <div class="callout danger">${icon("alert", 15)}<div><b>Airtable 拒绝了这个令牌的访问</b>
                <div class="ink2">令牌缺少权限，或没有把这个 Base 加入访问范围。在 Airtable 修改令牌后，点「重新连接」。</div>
                <details style="margin-top:6px"><summary class="muted" style="cursor:pointer;font-size:12px">详情</summary><span class="mono">403 INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND</span></details></div></div>
              <label class="field"><span>Base 链接或 ID</span><div class="input">appX8f2kQ9rT1mZ0</div></label>
              <label class="field"><span>个人访问令牌</span><div class="input">••••••••••••••••••••••<span style="margin-left:auto" class="muted">${icon("eye", 14)}</span></div></label>
            </form>
            <aside class="help"><b style="color:var(--tau-ink-1)">需要的权限</b>
              <ol><li><code>schema.bases:read</code></li><li><code>data.records:read</code></li><li>访问范围包含这个 Base</li></ol></aside>
          </div>`,
          foot: `<button class="btn ghost sm" style="margin-right:auto" data-go="source-empty">返回</button><button class="btn primary sm">重新连接</button>`,
        }),
      }),
  },
  "scanning-local": {
    title: "检查中（有总数）",
    notes: [
      "扫描开始后直接进入检查页的骨架，路线句已出现来源名；格式段显示「识别中」。",
      "导入器上报了总数就显示 <b>已读 3,480 / 21,960 篇</b> 和对应比例的条；没有总数时只显示已读数量和不定进度条，不估算百分比或剩余时间。",
      "「换一个来源」随时可点，会中止当前扫描并关闭来源会话。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("来源", "读书笔记", { go: "source-empty" })}<span class="fmt muted">Obsidian</span>${arrow}<span class="seg"><span class="k">导入到</span><span class="t muted">检查完成后选择</span></span>`,
          body: `<div class="scanning"><div class="big num">正在检查来源 · 已读 3,480 / 21,960 篇</div>
            <div style="width:280px;height:4px;border-radius:999px;background:var(--tau-bg-track);overflow:hidden"><i style="display:block;height:100%;width:16%;background:var(--tau-accent);border-radius:999px"></i></div>
            <div class="muted">只读取来源，不写入资料库。可以随时换一个来源。</div></div>`,
          impact: "扫描只读取来源，不会写入资料库",
          foot: `<button class="btn secondary sm" data-go="source-empty">换一个来源</button><button class="btn primary sm" disabled>导入</button>`,
        }),
      }),
  },
  "scanning-online": {
    title: "检查中（没有总数）",
    notes: ["在线来源只知道已读数量，显示不定进度条与「已读 1,250 条记录」，不出现百分比。"],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("来源", "Airtable · 客户管理", { go: "online-form" })}${arrow}<span class="seg"><span class="k">导入到</span><span class="t muted">检查完成后选择</span></span>`,
          body: `<div class="scanning"><div class="big num">正在读取 Airtable · 已读 1,250 条记录</div><div class="pulse"></div>
            <div class="muted">服务限流时会自动等待后继续。</div></div>`,
          impact: "只读取 Airtable，不会修改它",
          foot: `<button class="btn secondary sm" data-go="online-form">停止并返回</button><button class="btn primary sm" disabled>导入</button>`,
        }),
      }),
  },
  "format-ambiguous": {
    title: "多个格式都匹配",
    notes: [
      "检测到多个「确定」匹配时（扫描服务现在直接抛错），改为列出候选让用户选一个，附识别理由（ImportMatch.reason）。",
      "下方「都不是？」展开其余适用于这类来源的格式，最后一项总是「通用 Markdown」。",
      "选中后立即扫描，进入检查页。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("来源", "notes-export.zip", { go: "source-empty" })}${arrow}${seg("导入到", "卡片", { locked: true })}`,
          body: `<div class="pick">
            <div><div style="font-size:15px;font-weight:600">这个来源像是好几种格式，选一个继续</div>
            <div class="muted">不同格式对链接、标签和附件的处理不同。</div></div>
            <div class="cands" role="radiogroup">
              <button class="dopt" role="radio" aria-checked="true"><span class="radio"></span><span><div class="ttl">Notion HTML</div><div class="desc">发现 Notion 导出的 HTML 页面和内层 ZIP</div></span></button>
              <button class="dopt" role="radio" aria-checked="false"><span class="radio"></span><span><div class="ttl">Notion（Markdown + CSV）</div><div class="desc">发现带 32 位 ID 后缀的 Markdown 文件</div></span></button>
            </div>
            <details><summary class="muted" style="cursor:pointer">都不是？选择其他格式</summary>
              <div class="cands" style="margin-top:6px">${["HTML", "Markdown", "通用 Markdown"].map(f => `<button class="dopt" role="radio" aria-checked="false"><span class="radio"></span><span class="ttl">${f}</span></button>`).join("")}</div></details>
          </div>`,
          impact: "扫描只读取来源，不会写入资料库",
          foot: `<button class="btn secondary sm" data-go="source-empty">换一个来源</button><button class="btn primary sm" data-go="review">用 Notion HTML 检查</button>`,
        }),
      }),
  },
  "scan-failed": {
    title: "没有可导入的内容 / 扫描失败",
    notes: [
      "空来源和失败都留在检查页位置，用一段话说明发生了什么、可以怎么做：换格式、换来源、拆分来源。",
      "超出容量预算（十万项、单篇 16 MiB 等）属于可恢复错误，提示拆分后重试；原始错误文字放进详情。",
      "来源诊断（diagnostic）若存在，列在下方，帮助用户判断是不是选错了文件夹。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("来源", "Downloads", { go: "source-empty" })}<span class="fmt">${seg("格式", "通用 Markdown")}</span>${arrow}${seg("导入到", "卡片", { locked: true })}`,
          body: `<div class="pick" style="max-width:620px">
            <div class="callout warn">${icon("alert", 15)}<div><b>这个文件夹里没有找到能导入的笔记</b>
              <div class="ink2">按「通用 Markdown」读取了 1,286 个文件，都不是 Markdown 或表格。如果这是某个应用的导出，换成对应格式再试；或者选择导出里真正装笔记的那个文件夹。</div>
              <div class="acts"><button class="btn secondary sm">更换格式…</button><button class="btn secondary sm" data-go="source-empty">换一个来源</button></div></div></div>
            <div class="sectitle" style="margin-top:4px">读取时的提醒</div>
            <ul style="margin-left:18px" class="ink2"><li><span class="mono">Downloads/old.enex</span>：看起来是 Evernote 导出，可以单独选择这个文件</li></ul>
          </div>`,
          foot: `<button class="btn secondary sm">关闭</button>`,
        }),
      }),
  },
};

export { check };

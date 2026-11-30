import { appWindow, cardsPaper, dialog, icon, seg, arrow, check, routeObsidian } from "./parts.js";

const row = ({
  depth = 0,
  state = "on",
  folder = false,
  open = true,
  name,
  meta = "",
  tag = "",
  tone = "warn",
  focus = false,
  dim = false,
}) => `
  <div class="trow${focus ? " focus" : ""}${dim ? " dim" : ""}" role="treeitem" aria-level="${depth + 1}" ${folder ? `aria-expanded="${open}"` : ""} style="padding-left:${depth * 18 + 4}px">
    <span class="chev">${folder ? icon(open ? "down" : "right", 13) : ""}</span>${check(state)}
    <span class="muted">${icon(folder ? "folder" : "file", 14)}</span>
    <span class="name">${name}</span>${meta ? `<span class="cnt num">${meta}</span>` : ""}
    ${tag ? `<span class="tag ${tone}">${tag}</span>` : ""}
  </div>`;

const filters = (active = "全部") => `
  <div class="filters" role="toolbar" aria-label="筛选">
    <div class="input search"><span class="muted">${icon("search", 14)}</span><span class="ph">搜索标题或路径</span><span class="kbd" style="margin-left:auto">/</span></div>
    ${[
      ["全部", "21,960"],
      ["有提醒", "137"],
      ["不能导入", "8"],
      ["表格", "3"],
    ]
      .map(
        ([k, c]) =>
          `<button class="fchip" aria-pressed="${k === active}">${k}<span class="num">${c}</span></button>`
      )
      .join("")}
  </div>`;

const selbar = (text = "已选 21,812 篇 · 3 张表格") => `
  <div class="selbar"><span class="num">${text}</span><span class="end"><button class="link">全选</button><button class="link">全不选</button></span></div>`;

const bigTree = `
  ${row({ folder: true, name: "读书笔记", meta: "21,960", state: "mix" })}
  ${row({ depth: 1, folder: true, name: "2024", meta: "6,402" })}
  ${row({ depth: 2, name: "《思考，快与慢》摘录", tag: "2 个附件找不到" })}
  <div class="issue" style="margin-left:86px"><span class="k">导入后：图片位置保留文件名，可以之后手动补上</span>
    <span class="mono">assets/fig-3.png、assets/fig-4.png</span></div>
  ${row({ depth: 2, name: "系统之美 · 第 1 章" })}
  ${row({ depth: 2, name: "系统之美 · 第 2 章", tag: "块引用变为普通链接", tone: "mute" })}
  ${row({ depth: 2, name: "置顶索引", focus: true })}
  ${row({ depth: 1, folder: true, name: "2023", meta: "8,117", open: false })}
  ${row({ depth: 1, folder: true, name: "2022", meta: "7,201", state: "mix", open: false, tag: "未选 140 篇", tone: "mute" })}
  ${row({ depth: 1, folder: true, name: ".trash", meta: "8", state: "dis", open: false, tag: "不能导入", tone: "err", dim: true })}
  <div class="tgroup">${icon("table", 13)}表格 · 导入为数据库，列都按文本保存</div>
  ${row({ name: "书单.csv", meta: "1,204 行" })}
  ${row({ name: "阅读时间.csv", meta: "8,830 行" })}
  ${row({ name: "引用.csv", meta: "302 行", state: "off" })}`;

const destOptions = (active = "project", locked = "") => `
  <div class="dest" role="radiogroup" aria-label="导入到">
    <div class="sectitle">导入到</div>
    ${[
      ["project", "新项目", "保留文件夹结构，成为项目里的文档树"],
      ["existing", "已有项目…", "选择项目和放在哪个文档下面"],
      ["article", "文章", "每篇笔记一篇文章，顶层文件夹成为标签"],
      ["card", "卡片", "每篇笔记一张卡片，文件夹路径成为层级标签"],
    ]
      .map(
        ([
          k,
          t,
          d,
        ]) => `<button class="dopt" role="radio" aria-checked="${k === active}" ${locked && k !== active ? "disabled" : ""}><span class="radio"></span><span><div class="ttl">${t}</div><div class="desc">${d}</div></span></button>
        ${k === active && k === "project" ? `<label class="field" style="margin:2px 0 6px 35px"><div class="input">读书笔记</div></label>` : ""}`
      )
      .join("")}
  </div>`;

const sampleProject = `
  <div class="sample"><span class="cap">导入后的样子 · 用「系统之美 · 第 1 章」示范</span>
    <div class="tr">项目「读书笔记」<br>　└ 2024<br>　　└ <span class="on">系统之美 · 第 1 章</span><br>　　　正文、[[双链]] 转为 Tau 内链接</div></div>`;
const sampleCard = `
  <div class="sample"><span class="cap">导入后的样子 · 用「系统之美 · 第 1 章」示范</span>
    <div class="mini"><div class="h"># 系统之美 · 第 1 章</div><div class="p">存量是系统中能够看到、感觉到、计数或测量的要素……</div>
    <div class="tags"><span>读书笔记/2024</span><span>系统思考</span></div></div>
    <div class="cap">卡片没有标题栏，原标题作为正文第一行的一级标题。</div></div>`;

const keepList = ({ tags = false } = {}) => `
  <div class="keep"><div class="sectitle">会一起带上</div>
    <div class="kline"><span class="lbl">正文和格式</span><span class="v num">21,812 篇</span></div>
    <div class="kline"><span class="lbl">附件<div class="desc">保存到本地资源存储</div></span><button class="v num" data-go="review-issues">386 个 · 2 个找不到</button></div>
    <div class="kline"><span class="lbl">笔记之间的链接<div class="desc">变成 Tau 内的链接</div></span><button class="v num" data-go="review-issues">4,120 处 · 31 处找不到目标</button></div>
    <div class="kline"><span class="lbl">表格<div class="desc">导入为数据库</div></span><span class="v num">2 / 3 张</span></div>
    ${tags ? `<div class="opt"><span class="lbl">原来的标签<div class="desc">frontmatter tags 和正文 #标签</div></span><span class="switch on" role="switch" aria-checked="true"></span></div>` : ""}
  </div>`;

const reviewBody = ({ side, filter = "全部", tree = bigTree, sel } = {}) => `
  <div class="review">
    <div class="content">${filters(filter)}${selbar(sel)}<div class="tree" role="tree" aria-multiselectable="true">${tree}</div></div>
    <aside class="side">${side}</aside>
  </div>`;

const foot = (label = "导入 21,812 篇") =>
  `<button class="btn secondary sm">取消</button><button class="btn primary sm" data-go="running">${label}</button>`;

export const reviewScenes = {
  review: {
    title: "检查与去向（新项目）",
    notes: [
      "这是整个流程的中心：<b>左边决定导入哪些，右边决定导入到哪、会变成什么样</b>。不再是“来源 → 下一步 → 预览”两屏来回。",
      "顶部路线句「来源 读书笔记 · 格式 Obsidian → 导入到 新项目「读书笔记」」始终可见，各段可点：来源回到选择、格式打开更换菜单、去向聚焦右栏。导入开始后整句锁定。",
      "右栏「导入后的样子」拿来源里第一篇被选中的真实笔记示范，随去向切换（项目给树位置，卡片给卡片形态、标签），代替抽象说明。",
      "「会一起带上」把资源和链接的数量与问题合在一行，问题数是可点的链接，点了把左侧切到「有提醒」筛选。",
      "两万篇：树虚拟滚动，文件夹行显示篇数，默认只展开第一层；搜索按标题和路径过滤；勾文件夹级联整棵子树；未全选的文件夹标「未选 N 篇」。",
      "键盘：<span class='kbd'>/</span> 搜索，方向键移动，<span class='kbd'>←</span><span class='kbd'>→</span> 折叠展开，<span class='kbd'>Space</span> 勾选，<span class='kbd'>Ctrl</span>+<span class='kbd'>Enter</span> 导入。",
      "主按钮写清数量和单位，选择为 0 时禁用；应答区左侧的影响行：「导入后可在 设置 › 导入与导出 整批撤销」。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian(),
          body: reviewBody({ side: `${destOptions("project")}${sampleProject}${keepList()}` }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot(),
        }),
      }),
  },
  "review-card": {
    title: "检查与去向（卡片，入口锁定）",
    notes: [
      "从卡片页进入时，去向锁定。右栏不再展示四个选项，只留一行「导入到 卡片」和示范；标签开关出现（项目不需要）。",
      "卡片示范直接展示「原标题成为正文一级标题」「文件夹路径成为层级标签」，这两条是用户最容易意外的地方。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian("卡片", { locked: true }),
          body: reviewBody({
            side: `<div class="dest"><div class="sectitle">导入到</div><div class="kline" style="padding:0 2px"><span class="lbl"><b>卡片</b><div class="desc">从卡片页打开，固定导入为卡片</div></span></div></div>${sampleCard}${keepList({ tags: true })}`,
          }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot("导入 21,812 张"),
        }),
      }),
  },
  "review-existing": {
    title: "导入到已有项目",
    notes: [
      "选择「已有项目…」时在右栏原位展开一个小型项目树（复用 InsertNoteToTreeModal 的树形态），选项目再选放在哪个文档下；默认项目根。",
      "从文档树「导入到这里…」进入时这一步已确定，直接显示「论文 › 第 3 章」并锁定。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian("项目「论文」› 第 3 章"),
          body: reviewBody({
            side: `<div class="dest"><div class="sectitle">导入到</div>
              <button class="dopt" role="radio" aria-checked="false"><span class="radio"></span><span class="ttl">新项目</span></button>
              <button class="dopt" role="radio" aria-checked="true"><span class="radio"></span><span><div class="ttl">已有项目</div><div class="desc">放在所选文档下面，保留文件夹结构</div></span></button>
              <div class="ptree" style="width:auto;margin:4px 0 6px 30px">
                <div class="input" style="height:28px;margin-bottom:4px"><span class="muted">${icon("search", 13)}</span><span class="ph">搜索项目</span></div>
                <div class="n">${icon("right", 12)}毕业设计</div><div class="n">${icon("down", 12)}论文</div>
                <div class="n" style="padding-left:26px">摘要</div><div class="n on" style="padding-left:26px">第 3 章</div><div class="n" style="padding-left:26px">参考文献</div></div>
              <button class="dopt" role="radio" aria-checked="false"><span class="radio"></span><span class="ttl">文章</span></button>
              <button class="dopt" role="radio" aria-checked="false"><span class="radio"></span><span class="ttl">卡片</span></button></div>
              ${keepList()}`,
          }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot(),
        }),
      }),
  },
  "review-issues": {
    title: "只看有提醒的笔记",
    notes: [
      "「有提醒」筛选把树压成扁平列表，每行显示完整路径；行下展开问题说明，按影响写：<b>导入后会怎样</b> + 原始地址。",
      "提醒按类型分三种措辞：<b>附件找不到</b>（保留文件名）、<b>链接找不到目标</b>（保留为普通链接）、<b>格式转换</b>（块引用、嵌入等写法只保留文字或链接）。",
      "提醒不需要逐条处理，用户只需要判断要不要排除某几篇；所以这里也能直接取消勾选。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian(),
          body: reviewBody({
            filter: "有提醒",
            sel: "137 篇有提醒 · 已选 137 篇",
            tree: `
              ${row({ name: "《思考，快与慢》摘录", meta: "2024/", tag: "2 个附件找不到" })}
              <div class="issue"><span class="k">导入后图片位置保留文件名</span><span class="mono">assets/fig-3.png、assets/fig-4.png</span></div>
              ${row({ name: "卡片盒笔记法", meta: "2023/方法/", tag: "3 处链接找不到目标" })}
              <div class="issue"><span class="k">保留为普通链接文字，不会跳转</span><span class="mono">[[第二大脑]]、[[PARA]]、[[常青笔记]]</span></div>
              ${row({ name: "系统之美 · 第 2 章", meta: "2024/", tag: "块引用变为普通链接", tone: "mute" })}
              <div class="issue"><span class="k">块引用只能跳到来源笔记，不能定位到那一段</span><span class="mono">((a1b2c3))</span></div>
              ${row({ name: "重名：阅读清单", meta: "2022/、2023/", tag: "链接有歧义", tone: "warn" })}
              ${row({ name: "旧版周记 14", meta: "2022/周记/", tag: "1 个附件找不到" })}`,
            side: `${destOptions("project")}${keepList()}`,
          }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot(),
        }),
      }),
  },
  "review-skipped": {
    title: "不能导入的条目",
    notes: [
      "来自导入器诊断（severity: error）与不可选节点：加密笔记、回收站、损坏文件、超过单篇上限。它们出现在「不能导入」筛选里，勾选框禁用，原因写在行下。",
      "能给出补救办法的写补救办法（先在 Bear 解密后重新导出、拆分大文件）。",
      "其它不导入的普通文件（图片以外的无关文件）只在来源摘要里计数，不列成条目。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: `${seg("来源", "Bear 备份", { go: "source-empty" })}<span class="fmt">${seg("格式", "Bear")}</span>${arrow}${seg("导入到", "文章")}`,
          body: reviewBody({
            filter: "不能导入",
            sel: "8 篇不能导入，不会占用选择",
            tree: `
              ${row({ name: "银行卡信息", state: "dis", dim: true, tag: "加密", tone: "err" })}
              <div class="issue"><span class="k">加密笔记读不到正文。先在 Bear 里解密，再重新导出这几篇。</span></div>
              ${row({ name: "旧草稿 x5", state: "dis", dim: true, tag: "在回收站", tone: "mute" })}
              ${row({ name: "会议录音转写", state: "dis", dim: true, tag: "超过 16 MiB", tone: "err" })}
              <div class="issue"><span class="k">单篇正文最多 16 MiB。可以在 Bear 拆成几篇后重新导出。</span></div>
              ${row({ name: "untitled-17", state: "dis", dim: true, tag: "文件损坏", tone: "err" })}`,
            side: `${destOptions("article")}${keepList({ tags: true })}`,
          }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot("导入 2,304 篇"),
        }),
      }),
  },
  "review-format": {
    title: "更换格式",
    notes: [
      "点路线句里的「格式」段弹出菜单：顶部是自动识别的结果和理由，其后是适用于这类来源的其它格式（按导入器 kinds / extensions 过滤），插件格式带「插件」标注。",
      "换格式会重新扫描。若用户已经改动了勾选，先在菜单底部提示「换格式会重新检查，当前选择会重置」。",
      "在线来源不显示格式段。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian(),
          body: reviewBody({ side: `${destOptions("project")}${sampleProject}${keepList()}` }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot(),
          extra: `<div class="menu" style="left:calc(50% - 300px);top:96px;width:300px">
            <div class="mi on">${icon("check", 13)}Obsidian<span class="muted">自动识别</span></div>
            <div class="muted" style="padding:0 10px 4px 31px;font-size:12px">发现 .obsidian 配置目录</div><hr>
            <div class="mi" style="padding-left:31px">Logseq</div><div class="mi" style="padding-left:31px">Notion（Markdown + CSV）</div>
            <div class="mi" style="padding-left:31px">通用 Markdown</div><div class="mi" style="padding-left:31px">（插件格式）<span class="muted">插件</span></div><hr>
            <div class="muted" style="padding:2px 10px 4px;font-size:12px">换格式会重新检查，当前选择会重置</div></div>`,
        }),
      }),
  },
  "review-narrow": {
    title: "小窗口",
    notes: [
      "窗口宽度不足 760px 时右栏收成正文上方一条去向摘要「导入到 新项目「读书笔记」 · 21,812 篇 · 386 个附件」，点「更改」在同一窗口内切到去向面板（带返回）。",
      "路线句换行显示；应答区保持一行，主按钮始终可见。",
    ],
    html: () =>
      appWindow({
        narrow: true,
        paper: cardsPaper,
        over: dialog({
          narrow: true,
          route: routeObsidian(),
          body: `<div class="destbar"><span class="num">导入到 <b>新项目「读书笔记」</b> · 21,812 篇 · 386 个附件</span><button class="link" style="margin-left:auto">更改</button></div>
            ${reviewBody({ side: "" })}`,
          impact: "导入后可整批撤销",
          foot: foot(),
        }),
      }),
  },
  "change-source": {
    title: "检查中换来源",
    notes: [
      "点路线句里的「来源」回到来源选择。已经检查过的来源会被关闭，勾选和格式丢弃；若用户已改动勾选，先用一个小确认：「换一个来源会丢掉当前的选择」。",
      "这对应契约：切换后不能执行过期计划。实现上换来源时关闭旧计划，主按钮只绑定当前计划。",
    ],
    html: () =>
      appWindow({
        paper: cardsPaper,
        over: dialog({
          route: routeObsidian(),
          body: reviewBody({ side: `${destOptions("project")}${keepList()}` }),
          impact: "导入后可在 设置 › 导入与导出 整批撤销",
          foot: foot(),
          extra: `<div class="stacked"><div class="confirm"><h3>换一个来源？</h3><p>当前的勾选（已取消 148 篇）会丢掉，需要重新检查新来源。</p>
            <div class="foot"><button class="btn secondary sm">继续检查当前来源</button><button class="btn primary sm" data-go="source-empty">换来源</button></div></div></div>`,
        }),
      }),
  },
};

/* 路线 A 交互设计稿：个人知识库 6 个真实场景数据与通用色板/工具定义 */
(function (global) {
  const PALETTES = [
    { id: "sand", label: "暖沙", fillVar: "--sw-sand-fill", strokeVar: "--sw-sand-stroke" },
    { id: "sage", label: "鼠尾草", fillVar: "--sw-sage-fill", strokeVar: "--sw-sage-stroke" },
    { id: "sky", label: "灰蓝", fillVar: "--sw-sky-fill", strokeVar: "--sw-sky-stroke" },
    { id: "plum", label: "烟紫", fillVar: "--sw-plum-fill", strokeVar: "--sw-plum-stroke" },
    { id: "rose", label: "陶粉", fillVar: "--sw-rose-fill", strokeVar: "--sw-rose-stroke" },
    { id: "ink", label: "可可墨", fillVar: "--sw-ink-fill", strokeVar: "--sw-ink-stroke" },
  ];

  /** 用真实可读的矢量知识图表生成数据 URL，确保离线打开设计稿时图片清晰、支持无损裁剪 */
  function createPaperFigureSvgDataUrl() {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="440" viewBox="0 0 720 440">
      <rect width="720" height="440" fill="#fbf7ef"/>
      <rect x="20" y="20" width="680" height="400" rx="14" fill="#fffdf9" stroke="#e5dccb" stroke-width="2"/>
      <text x="48" y="62" font-family="-apple-system,PingFang SC,sans-serif" font-size="18" font-weight="600" fill="#43392c">图 3.2 · 阅读信息向长期知识库的巩固路径</text>
      <text x="48" y="84" font-family="-apple-system,PingFang SC,sans-serif" font-size="12" fill="#8b7d69">摘自《有效阅读与卡片盒笔记法》第 4 章 · 双通道编码与间隔提取示意</text>
      <line x1="48" y1="102" x2="672" y2="102" stroke="#ece4d6" stroke-width="1.5"/>

      <g transform="translate(48, 128)">
        <rect width="164" height="112" rx="12" fill="#f6eadc" stroke="#c48a52" stroke-width="2"/>
        <text x="82" y="42" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="14" font-weight="600" fill="#43392c">原始输入</text>
        <text x="82" y="66" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">书籍批注 · 论文摘录</text>
        <text x="82" y="86" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">语音速记 · 网页剪藏</text>
      </g>

      <path d="M 212 184 L 266 184" stroke="#a05236" stroke-width="2.2" fill="none"/>
      <polygon points="266,184 256,178 256,190" fill="#a05236"/>

      <g transform="translate(274, 128)">
        <rect width="172" height="112" rx="12" fill="#e5efe6" stroke="#61795f" stroke-width="2"/>
        <text x="86" y="42" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="14" font-weight="600" fill="#43392c">白板空间整理</text>
        <text x="86" y="66" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">聚类对比 · 因果连线</text>
        <text x="86" y="86" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">发现隐性结构缺口</text>
      </g>

      <path d="M 446 184 L 500 184" stroke="#61795f" stroke-width="2.2" fill="none"/>
      <polygon points="500,184 490,178 490,190" fill="#61795f"/>

      <g transform="translate(508, 128)">
        <rect width="164" height="112" rx="12" fill="#e2ebf5" stroke="#5c7d99" stroke-width="2"/>
        <text x="82" y="42" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="14" font-weight="600" fill="#43392c">常青卡片网络</text>
        <text x="82" y="66" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">原子观点 · 双向引用</text>
        <text x="82" y="86" text-anchor="middle" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#6a5c49">支持写作与复用</text>
      </g>

      <rect x="48" y="276" width="624" height="106" rx="10" fill="#f7f2e8" stroke="#e5dccb" stroke-width="1.5"/>
      <text x="68" y="304" font-family="-apple-system,PingFang SC,sans-serif" font-size="12.5" font-weight="600" fill="#43392c">底部冗余页脚区域（适合用原位裁剪裁去，仅保留上方核心三步图）</text>
      <text x="68" y="330" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#8b7d69">参考文献：Ahrens, S. (2017). How to Take Smart Notes. / Baddeley, A. (2000). Episodic buffer.</text>
      <text x="68" y="354" font-family="-apple-system,PingFang SC,sans-serif" font-size="11.5" fill="#a89a85">扫描页码 p.118 · 左侧与底部留白较多，拖拽裁剪框可精确截取主流程图，原图随时可恢复。</text>
    </svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  const FIGURE_URL = createPaperFigureSvgDataUrl();

  const MERMAID_PRESETS = {
    flow: `flowchart LR
  A[原始阅读摘录] --> B[白板空间归类]
  B --> C{是否存在逻辑缺口}
  C -->|是| D[补充反例与查证]
  C -->|否| E[沉淀常青卡片]
  D --> B`,
    reading: `flowchart TD
  R[《思考，快与慢》核心模型] --> S1[系统一：快速直觉]
  R --> S2[系统二：慢速分析]
  S1 --> H1[可得性启发式]
  S1 --> H2[锚定效应]
  S2 --> H3[认知吝啬与纠偏]`,
  };

  function makeScenes() {
    return [
      {
        id: "batch",
        title: "1. 多选批量样式与缩放",
        brief:
          "已默认多选 4 个样式各异的节点：试试<b>拖拽共享包围盒任意角柄</b>等比/自由联合缩放（按住 Shift 锁定比例），或在上方属性条<b>批量统一配色、填充模式、线宽与手绘笔触</b>。",
        tool: "select",
        selectedIds: ["n1", "n2", "n3", "n4"],
        nodes: [
          {
            id: "n1",
            type: "shape",
            shape: "rect",
            x: 170,
            y: 160,
            w: 168,
            h: 82,
            tag: "核心概念",
            title: "双系统思维模型",
            palette: "sand",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "n2",
            type: "shape",
            shape: "pill",
            x: 410,
            y: 148,
            w: 166,
            h: 72,
            tag: "心理机制",
            title: "可得性启发式",
            palette: "sage",
            fillMode: "solid",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "n3",
            type: "shape",
            shape: "note",
            x: 205,
            y: 300,
            w: 186,
            h: 98,
            tag: "读书批注",
            title: "判断偏差的来源",
            sub: "容易想起的例子往往被高估概率",
            palette: "sky",
            fillMode: "outline",
            strokeWidth: 1,
            sketch: true,
          },
          {
            id: "n4",
            type: "shape",
            shape: "rect",
            x: 455,
            y: 288,
            w: 176,
            h: 88,
            tag: "实践清单",
            title: "事前验尸检查法",
            palette: "plum",
            fillMode: "soft",
            strokeWidth: 4,
            sketch: false,
          },
          {
            id: "n5",
            type: "shape",
            shape: "rect",
            x: 705,
            y: 215,
            w: 164,
            h: 84,
            tag: "未选中参照",
            title: "对比节点（未选）",
            palette: "rose",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
        ],
        arrows: [
          { id: "a1", from: "n1", to: "n2", fromSide: "right", toSide: "left", waypoints: null },
          { id: "a2", from: "n1", to: "n3", fromSide: "bottom", toSide: "top", waypoints: null },
        ],
        strokes: [],
      },
      {
        id: "flow",
        title: "2. 四向快捷流式创建",
        brief:
          "选中任意节点后，四周浮现轻巧 <b>+ 创建点</b>（路过不闪烁）：<b>轻点 +</b> 直接沿该方向生长同风格节点并自动连线、进入编辑；<b>按住 + 拖拽</b> 可落点到任意位置；也支持 <b>⌘/Ctrl + 方向键</b> 键盘连画。",
        tool: "select",
        selectedIds: ["f2"],
        nodes: [
          {
            id: "f1",
            type: "shape",
            shape: "rect",
            x: 130,
            y: 225,
            w: 172,
            h: 78,
            tag: "起点",
            title: "阅读《卡片笔记写作法》",
            palette: "sand",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "f2",
            type: "shape",
            shape: "rect",
            x: 382,
            y: 225,
            w: 172,
            h: 78,
            tag: "当前聚焦",
            title: "用自己的话重写文献笔记",
            palette: "sage",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
        ],
        arrows: [
          { id: "fa1", from: "f1", to: "f2", fromSide: "right", toSide: "left", waypoints: null },
        ],
        strokes: [],
      },
      {
        id: "waypoints",
        title: "3. 折线箭头手动拐点",
        brief:
          "已选中正交连线：拖拽中段圆柄可<b>沿垂直/水平轴精调折线位置</b>（自动吸附对齐并保存手动拐点）；<b>双击手柄</b>或点属性条<b>「重置自动路由」</b>立即恢复自动走线。",
        tool: "select",
        selectedIds: ["wa1"],
        nodes: [
          {
            id: "w1",
            type: "shape",
            shape: "rect",
            x: 120,
            y: 165,
            w: 162,
            h: 76,
            tag: "概念 A",
            title: "工作记忆容量有限",
            palette: "sky",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "w_obs",
            type: "shape",
            shape: "note",
            x: 365,
            y: 185,
            w: 168,
            h: 112,
            tag: "中间障碍卡",
            title: "外部化认知工具",
            sub: "拖动折线中段柄，自由决定从上方、下方或侧边绕行",
            palette: "sand",
            fillMode: "soft",
            strokeWidth: 1.5,
            sketch: false,
          },
          {
            id: "w2",
            type: "shape",
            shape: "rect",
            x: 620,
            y: 265,
            w: 166,
            h: 76,
            tag: "概念 B",
            title: "组块化编码策略",
            palette: "sage",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "w3",
            type: "shape",
            shape: "rect",
            x: 620,
            y: 115,
            w: 166,
            h: 72,
            tag: "概念 C",
            title: "提取练习强化",
            palette: "plum",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
        ],
        arrows: [
          {
            id: "wa1",
            from: "w1",
            to: "w2",
            fromSide: "right",
            toSide: "left",
            label: "驱动",
            waypoints: [
              { x: 325, y: 203 },
              { x: 325, y: 345 },
              { x: 568, y: 345 },
              { x: 568, y: 303 },
            ],
          },
          {
            id: "wa2",
            from: "w1",
            to: "w3",
            fromSide: "right",
            toSide: "left",
            label: "促进",
            waypoints: null,
          },
        ],
        strokes: [],
      },
      {
        id: "eraser",
        title: "4. 手写笔迹橡皮擦",
        brief:
          "当前激活<b>橡皮擦（E）</b>：在顶部或弹层切换<b>「整笔擦」</b>（划过即整笔高亮并删除）与<b>「分段擦」</b>（按橡皮半径精准切开保留余段）；切回<b>画笔（P）</b>可继续补画，全部支持 ⌘Z 撤销。",
        tool: "eraser",
        selectedIds: [],
        nodes: [
          {
            id: "e1",
            type: "shape",
            shape: "note",
            x: 175,
            y: 160,
            w: 230,
            h: 120,
            tag: "阅读底卡（不会被橡皮误擦）",
            title: "费曼学习法四步循环",
            sub: "选定概念 → 向外行人讲清 → 找出卡壳处回查 → 简化与类比",
            palette: "sand",
            fillMode: "soft",
            strokeWidth: 1.5,
            sketch: false,
          },
          {
            id: "e2",
            type: "shape",
            shape: "note",
            x: 490,
            y: 235,
            w: 224,
            h: 112,
            tag: "反思卡片",
            title: "卡壳点即知识边界",
            sub: "手写圈注与连线只擦笔迹，不误删卡片本身",
            palette: "sage",
            fillMode: "soft",
            strokeWidth: 1.5,
            sketch: false,
          },
        ],
        arrows: [],
        strokes: [
          {
            id: "s1",
            color: "#b0564d",
            width: 4,
            points: [
              { x: 158, y: 150 },
              { x: 230, y: 138 },
              { x: 335, y: 140 },
              { x: 422, y: 162 },
              { x: 428, y: 235 },
              { x: 392, y: 295 },
              { x: 265, y: 300 },
              { x: 166, y: 278 },
              { x: 152, y: 205 },
              { x: 162, y: 156 },
            ],
          },
          {
            id: "s2",
            color: "#a05236",
            width: 3.5,
            points: [
              { x: 416, y: 224 },
              { x: 438, y: 236 },
              { x: 458, y: 254 },
              { x: 480, y: 276 },
            ],
          },
          {
            id: "s3",
            color: "#5c7d99",
            width: 5,
            points: [
              { x: 195, y: 348 },
              { x: 252, y: 336 },
              { x: 312, y: 356 },
              { x: 374, y: 338 },
              { x: 434, y: 358 },
              { x: 472, y: 344 },
            ],
          },
          {
            id: "s4",
            color: "#61795f",
            width: 4,
            points: [
              { x: 525, y: 158 },
              { x: 565, y: 142 },
              { x: 615, y: 154 },
              { x: 662, y: 142 },
              { x: 702, y: 162 },
              { x: 684, y: 192 },
              { x: 625, y: 198 },
              { x: 558, y: 192 },
            ],
          },
        ],
      },
      {
        id: "crop",
        title: "5. 非破坏性图片裁剪",
        brief:
          "原图永远保留：点击上方属性条<b>「裁剪」</b>或<b>双击图片</b>进入原位裁剪模式，拖拽 8 个裁剪手柄或切换比例预设（自由 / 1:1 / 16:9 / 4:3），确认后仅保存裁切框，随时可二次调整或<b>恢复原图</b>。",
        tool: "select",
        selectedIds: ["img1"],
        nodes: [
          {
            id: "img1",
            type: "image",
            x: 185,
            y: 120,
            w: 504,
            h: 308,
            naturalW: 720,
            naturalH: 440,
            src: FIGURE_URL,
            caption: "论文图 3.2 · 信息巩固路径（双击或点「裁剪」裁去底部冗余页脚）",
            // 归一化裁剪框 [0..1]
            crop: { x: 0, y: 0, w: 1, h: 1 },
          },
        ],
        arrows: [],
        strokes: [],
      },
      {
        id: "io",
        title: "6. 导出与跨生态导入",
        brief:
          "面向个人知识库互通：点击顶部<b>「导出」</b>体验 <b>PNG / SVG / PDF / JSON Canvas (.canvas)</b> 真实内容预览与下载；点击<b>「导入 Mermaid / Canvas」</b>粘贴语法实时预览并一键生成原生可编辑图形。",
        tool: "select",
        selectedIds: [],
        nodes: [
          {
            id: "io1",
            type: "shape",
            shape: "rect",
            x: 145,
            y: 190,
            w: 170,
            h: 76,
            tag: "知识输入",
            title: "书籍 / 论文精读",
            palette: "sand",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "io2",
            type: "shape",
            shape: "rect",
            x: 395,
            y: 138,
            w: 178,
            h: 76,
            tag: "空间梳理",
            title: "白板概念图谱",
            palette: "sage",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "io3",
            type: "shape",
            shape: "rect",
            x: 395,
            y: 256,
            w: 178,
            h: 76,
            tag: "跨工具互通",
            title: "Obsidian JSON Canvas",
            palette: "sky",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
          {
            id: "io4",
            type: "shape",
            shape: "pill",
            x: 650,
            y: 196,
            w: 162,
            h: 72,
            tag: "可复用产物",
            title: "矢量 SVG / 文章配图",
            palette: "plum",
            fillMode: "soft",
            strokeWidth: 2,
            sketch: false,
          },
        ],
        arrows: [
          {
            id: "ioa1",
            from: "io1",
            to: "io2",
            fromSide: "right",
            toSide: "left",
            waypoints: null,
          },
          {
            id: "ioa2",
            from: "io1",
            to: "io3",
            fromSide: "right",
            toSide: "left",
            waypoints: null,
          },
          {
            id: "ioa3",
            from: "io2",
            to: "io4",
            fromSide: "right",
            toSide: "left",
            waypoints: null,
          },
          {
            id: "ioa4",
            from: "io3",
            to: "io4",
            fromSide: "right",
            toSide: "left",
            waypoints: null,
          },
        ],
        strokes: [],
      },
    ];
  }

  global.RouteAData = {
    PALETTES,
    FIGURE_URL,
    MERMAID_PRESETS,
    makeScenes,
  };
})(window);

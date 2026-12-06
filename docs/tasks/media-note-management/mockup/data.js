/* 示例数据模型与运行时状态 */
(function () {
  const MM = (window.MM = window.MM || {});

  function makePeaks(seed, count) {
    const arr = [];
    let v = seed;
    for (let i = 0; i < count; i++) {
      v = (v * 9301 + 49297) % 233280;
      const base = 0.16 + (v / 233280) * 0.78;
      const wave = 0.65 + 0.35 * Math.sin(i * 0.45 + seed);
      arr.push(Number(Math.min(0.96, Math.max(0.12, base * wave)).toFixed(2)));
    }
    return arr;
  }

  MM.PROJECTS = [
    { id: "p1", title: "分布式同步设计" },
    { id: "p2", title: "桌面端体验升级" },
    { id: "p3", title: "检索性能优化" },
  ];

  MM.buildSeedItems = function () {
    return [
      {
        id: "v1",
        kind: "video",
        sourceKind: "local",
        sourceLabel: "本地 MP4",
        title: "分布式事务与 CRDT 一致性实战课 · 第 4 讲",
        author: "周明远",
        venue: "系统架构进阶班",
        memo: "重点看 Yjs 状态向量压缩与离线合并冲突那段，适合迁入正文同步方案。",
        tags: ["技术/后端", "技术/架构"],
        status: "watching",
        prevStatus: "watching",
        duration: 2820,
        position: 1524,
        lastOpen: 1733460000,
        updated: "今天 11:40",
        hue: 26,
        transcriptStatus: "ready",
        crossRefs: 3,
        linkedProjects: ["p1"],
        chapters: [0, 620, 1420, 2180],
        speakers: ["周明远"],
        segments: [
          {
            t: 128,
            spk: "周明远",
            text: "我们先回顾本地优先应用最核心的挑战：离线编辑数小时后重新上线，如何零丢失合并？",
          },
          {
            t: 640,
            spk: "周明远",
            text: "与 OT 不同，CRDT 将冲突消解规则内置进数据结构，状态向量让增量同步变得非常轻。",
          },
          {
            t: 1495,
            spk: "周明远",
            text: "关键技巧在于把高频细粒度修改与快照归档分层，避免每次打开文档都重放全量操作日志。",
          },
          {
            t: 1538,
            spk: "周明远",
            text: "这里展示的基准曲线可以看到，压缩快照后首屏恢复耗时从 420ms 降到了 38ms。",
          },
          {
            t: 2210,
            spk: "周明远",
            text: "最后总结三个工程边界：垃圾回收窗口、大附件外部引用以及只读投影表的幂等刷新。",
          },
        ],
        notes: [
          {
            id: "n1",
            title: "架构要点摘录",
            blocks: [
              {
                type: "ts",
                t: 640,
                text: "CRDT 状态向量天然适合端侧离线合并，但仍需控制快照体积。",
              },
              { type: "shot", t: 1538, caption: "状态向量压缩前后冷启动耗时对比（420ms → 38ms）" },
              {
                type: "ts",
                t: 2210,
                text: "大附件与视频源保留外部引用，不直接塞进 Yjs 更新日志。",
              },
            ],
          },
          {
            id: "n2",
            title: "待核对问题",
            blocks: [
              {
                type: "text",
                text: "1. 我们的 update_time 乐观锁在同步投影时需与元数据更新解耦。",
              },
              { type: "text", text: "2. 确认多端删除引用时的 tombstones 保留窗口。" },
            ],
          },
        ],
      },
      {
        id: "a1",
        kind: "audio",
        sourceKind: "recording",
        sourceLabel: "内置录音",
        title: "产品评审会：音视频笔记库边界与删除语义",
        author: "产品与客户端组",
        venue: "桌面端核心周会",
        memo: "确认项目删除改为仅解绑，库内删除前必须给关联项目与引用影响提示。",
        tags: ["工作/评审", "产品"],
        status: "watching",
        prevStatus: "watching",
        duration: 1980,
        position: 1228,
        lastOpen: 1733452000,
        updated: "昨天 18:20",
        peaks: makePeaks(13, 64),
        transcriptStatus: "ready",
        crossRefs: 2,
        linkedProjects: ["p2"],
        chapters: [0, 540, 1180],
        speakers: ["林澈", "唐宁", "顾言"],
        segments: [
          {
            t: 95,
            spk: "林澈",
            text: "今天对齐音视频笔记独立管理的边界，核心诉求是像 PDF 一样可独立整理，点进去还是项目里的详情体验。",
          },
          {
            t: 560,
            spk: "唐宁",
            text: "数据层 video_notes 和 audio_note_sources 已经独立，保持双表不合并风险最小。",
          },
          {
            t: 1210,
            spk: "顾言",
            text: "重点要改项目删除逻辑：从项目移除只能删 project_item，不能把用户在库里记的笔记一锅端。",
          },
          {
            t: 1580,
            spk: "林澈",
            text: "同意，库内删除再弹影响汇总，列清楚关联项目和时间戳引用数。",
          },
        ],
        notes: [
          {
            id: "na1",
            title: "会议纪要与决议",
            blocks: [
              {
                type: "ts",
                t: 560,
                text: "决议：双表增量加列，查询层统一投影，不触碰历史退役表名。",
              },
              {
                type: "ts",
                t: 1210,
                text: "决议：项目项删除改为解绑引用；库内彻底删除统一走影响分析确认。",
              },
            ],
          },
        ],
      },
      {
        id: "v2",
        kind: "video",
        sourceKind: "plugin",
        sourceLabel: "Bilibili 插件",
        title: "React Compiler 底层原理与渲染基准拆解",
        author: "前端深潜",
        venue: "Bilibili · 技术精选",
        memo: "",
        tags: ["技术/前端"],
        status: "unwatched",
        prevStatus: "unwatched",
        duration: 1490,
        position: 0,
        lastOpen: 0,
        updated: "昨天 14:05",
        hue: 204,
        transcriptStatus: "ready",
        crossRefs: 0,
        linkedProjects: [],
        chapters: [0, 480, 1020],
        speakers: ["前端深潜"],
        segments: [
          {
            t: 42,
            spk: "前端深潜",
            text: "React Compiler 并不是简单的自动包一层 useMemo，它在 HIR 中间表示层做响应式依赖图分析。",
          },
          {
            t: 510,
            spk: "前端深潜",
            text: "当列表渲染达到千级卡片时，细粒度缓存能把重绘帧耗时压到 4ms 以内。",
          },
        ],
        notes: [],
      },
      {
        id: "a2",
        kind: "audio",
        sourceKind: "local",
        sourceLabel: "本地 M4A",
        title: "EP.42 如何构建以暖纸为核心的个人知识工具",
        author: "设计对谈",
        venue: "小宇宙播客",
        memo: "关于「少即是多」与去除双侧栏认知负担的观点很有启发。",
        tags: ["设计/交互", "产品"],
        status: "done",
        prevStatus: "done",
        duration: 3120,
        position: 3120,
        lastOpen: 1733390000,
        updated: "3 天前",
        peaks: makePeaks(29, 64),
        transcriptStatus: "ready",
        crossRefs: 1,
        linkedProjects: [],
        chapters: [0, 960, 2100],
        speakers: ["主持", "嘉宾"],
        segments: [
          {
            t: 320,
            spk: "嘉宾",
            text: "工具应该像一张干净的书桌纸面，把高频动作留在顺手的位置，把低频设置收进弹窗。",
          },
          {
            t: 1840,
            spk: "嘉宾",
            text: "浏览视图让人快速认出资料，列表视图才用来批量核对元信息，两者别混成一种脏卡片。",
          },
        ],
        notes: [
          {
            id: "na2",
            title: "设计原则启发",
            blocks: [
              {
                type: "ts",
                t: 1840,
                text: "卡片只留识别信息（封面/波形、标题、进度、笔记数），标签留给侧栏与列表视图。",
              },
            ],
          },
        ],
      },
      {
        id: "v3",
        kind: "video",
        sourceKind: "remote",
        sourceLabel: "远程流",
        title: "SQLite WAL 模式与 FTS5 中文分词调优",
        author: "陈思齐",
        venue: "数据库公开课",
        memo: "转写完成后补录 FTS5 前缀索引参数。",
        tags: ["技术/后端"],
        status: "watching",
        prevStatus: "watching",
        duration: 2160,
        position: 756,
        lastOpen: 1733446000,
        updated: "今天 09:15",
        hue: 142,
        transcriptStatus: "transcribing",
        transcribePct: 64,
        crossRefs: 0,
        linkedProjects: ["p3"],
        chapters: [0, 900],
        speakers: ["陈思齐"],
        segments: [],
        notes: [
          {
            id: "nv3",
            title: "调优清单",
            blocks: [
              {
                type: "ts",
                t: 756,
                text: "开启 WAL 后读事务不阻塞写提交，适合后台索引与前台阅读并发。",
              },
            ],
          },
        ],
      },
      {
        id: "a3",
        kind: "audio",
        sourceKind: "local",
        sourceLabel: "本地 MP3",
        title: "Local-First Software 十年回顾与实践访谈",
        author: "Ink & Switch",
        venue: "Local-First FM",
        memo: "",
        tags: ["学习/英语", "技术/架构"],
        status: "unwatched",
        prevStatus: "unwatched",
        duration: 2640,
        position: 0,
        lastOpen: 0,
        updated: "4 天前",
        peaks: makePeaks(47, 64),
        transcriptStatus: "none",
        crossRefs: 0,
        linkedProjects: [],
        chapters: [],
        speakers: [],
        segments: [],
        notes: [],
      },
      {
        id: "v4",
        kind: "video",
        sourceKind: "local",
        sourceLabel: "本地 MP4",
        title: "客户访谈录像 #08：重度研究者的文献与视频流",
        author: "用户研究组",
        venue: "访谈归档",
        memo: "原外接硬盘路径已变动，但既有笔记与转写稿仍可完整查阅。",
        tags: ["工作/调研"],
        status: "watching",
        prevStatus: "watching",
        duration: 1650,
        position: 297,
        lastOpen: 1733320000,
        updated: "5 天前",
        hue: 350,
        transcriptStatus: "ready",
        sourceMissing: true,
        sourcePath: "/Volumes/Archive-2026/interviews/user-08.mp4",
        crossRefs: 1,
        linkedProjects: ["p2"],
        chapters: [0, 720],
        speakers: ["研究员", "受访者"],
        segments: [
          {
            t: 280,
            spk: "受访者",
            text: "我经常一边看会议录屏一边跳回以前的文章，如果视频挪了位置，至少笔记不能跟着丢。",
          },
        ],
        notes: [
          {
            id: "nv4",
            title: "访谈摘录",
            blocks: [
              {
                type: "ts",
                t: 280,
                text: "用户极度看重「源文件移动后笔记与转写稿仍完整可读 + 一键重新定位」。",
              },
            ],
          },
        ],
      },
      {
        id: "v5",
        kind: "video",
        sourceKind: "plugin",
        sourceLabel: "YouTube 插件",
        title: "Making Local-First Apps Feel Instant (Keynote)",
        author: "Martin Kleppmann",
        venue: "YouTube",
        memo: "",
        tags: ["技术/架构", "学习/英语"],
        status: "done",
        prevStatus: "done",
        duration: 2340,
        position: 2340,
        lastOpen: 1733250000,
        updated: "1 周前",
        hue: 42,
        transcriptStatus: "ready",
        pluginDisabled: true,
        crossRefs: 0,
        linkedProjects: [],
        chapters: [0, 1100],
        speakers: ["Martin Kleppmann"],
        segments: [
          {
            t: 410,
            spk: "Martin Kleppmann",
            text: "Instant interaction means zero network round-trip on the critical path of reading and writing.",
          },
        ],
        notes: [
          {
            id: "nv5",
            title: "Keynote Notes",
            blocks: [
              { type: "ts", t: 410, text: "所有高频交互都应在本地瞬间响应，异步同步放到后台。" },
            ],
          },
        ],
      },
      {
        id: "v6",
        kind: "video",
        sourceKind: "local",
        sourceLabel: "本地 MOV",
        title: "2025 Q4 旧版桌面端壳层重构复盘录像",
        author: "工程效率组",
        venue: "内部分享",
        memo: "历史参考，已完成复盘归档。",
        tags: ["工作/复盘"],
        status: "archived",
        prevStatus: "done",
        duration: 1800,
        position: 1800,
        lastOpen: 1732900000,
        updated: "2 周前",
        hue: 265,
        transcriptStatus: "ready",
        crossRefs: 0,
        linkedProjects: [],
        chapters: [0, 900],
        speakers: ["工程效率组"],
        segments: [],
        notes: [
          {
            id: "nv6",
            title: "复盘纪要",
            blocks: [{ type: "text", text: "Page 协议落地后壳层切换抖动彻底消除。" }],
          },
        ],
      },
    ];
  };

  MM.initState = function () {
    MM.state = {
      items: MM.buildSeedItems(),
      route: "library",
      activeId: "v1",
      scene: "browse",
      sideCollapsed: false,
      expandedTags: new Set(["技术", "工作"]),
      filter: { tag: "", kind: "all", status: "all", onlyNoNotes: false, q: "", sort: "recent" },
      viewMode: "grid",
      selected: new Set(),
      lastClickedId: null,
      detail: {
        playing: false,
        rate: 1.0,
        showSub: true,
        skipSilence: false,
        activeNoteIdx: 0,
        aiOpen: false,
        aiMessages: [
          {
            role: "bot",
            text: "已载入当前媒体转写稿与全部关联笔记。可以直接问我总结要点、提炼待办或定位某个观点的时间戳。",
          },
        ],
      },
      recording: {
        active: false,
        paused: false,
        elapsed: 146,
        bars: makePeaks(7, 42),
      },
      edgeDemo: "none",
    };
  };

  MM.initState();
})();

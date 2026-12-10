// P1 交互设计稿示例数据（层级卡组、水蛭卡、搁置卡、真实保留率、90天预测、2400张虚拟列表卡）
window.P1Data = (() => {
  const INITIAL_DECKS = [
    {
      id: 1,
      parentId: null,
      name: "计算机基础",
      emoji: "💻",
      color: "#5c7d99",
      ownNew: 2,
      ownLearning: 0,
      ownReview: 3,
      totalOwn: 18,
      spark: [4, 7, 5, 9, 6, 8, 5],
      scheduleOverride: false,
    },
    {
      id: 2,
      parentId: 1,
      name: "操作系统",
      emoji: "⚙️",
      color: "#5c7d99",
      ownNew: 4,
      ownLearning: 2,
      ownReview: 8,
      totalOwn: 64,
      spark: [6, 9, 11, 7, 14, 9, 10],
      scheduleOverride: true,
      desiredRetention: 0.92,
    },
    {
      id: 3,
      parentId: 2,
      name: "内存管理与虚拟页",
      emoji: "🧩",
      color: "#8a7aa6",
      ownNew: 5,
      ownLearning: 1,
      ownReview: 6,
      totalOwn: 42,
      spark: [3, 4, 6, 8, 5, 4, 7],
      scheduleOverride: false,
    },
    {
      id: 4,
      parentId: 2,
      name: "进程调度与锁",
      emoji: "🔀",
      color: "#61795f",
      ownNew: 3,
      ownLearning: 2,
      ownReview: 5,
      totalOwn: 39,
      spark: [2, 5, 4, 6, 7, 5, 4],
      scheduleOverride: false,
    },
    {
      id: 5,
      parentId: 1,
      name: "算法面试",
      emoji: "📐",
      color: "#d97757",
      ownNew: 6,
      ownLearning: 1,
      ownReview: 9,
      totalOwn: 86,
      spark: [8, 12, 10, 15, 9, 11, 13],
      scheduleOverride: true,
      desiredRetention: 0.94,
    },
    {
      id: 6,
      parentId: null,
      name: "英语阅读词汇",
      emoji: "📖",
      color: "#a38c4d",
      ownNew: 8,
      ownLearning: 0,
      ownReview: 11,
      totalOwn: 210,
      spark: [11, 14, 12, 16, 10, 13, 12],
      scheduleOverride: false,
    },
  ];

  const SAMPLE_CARDS = [
    {
      id: 101,
      deckId: 3,
      type: "qa",
      difficulty: "advanced",
      status: "review",
      prompt: "TLB Miss 时，现代 CPU 的硬件页表遍历（Page Table Walk）与软件处理有什么核心差异？",
      answer:
        "x86-64/ARM 由 MMU 硬件直接走多级页表填充 TLB，延迟低且不进内核态；早期 MIPS 等架构触发异常交由 OS 软件填充，灵活性高但上下文切换开销大。",
      tags: ["内存", "体系结构"],
      stability: 3.4,
      lapses: 9,
      dueDays: 0,
      buried: false,
      recentWrong: true,
      refTitle: "深入理解计算机系统 · 第 9 章笔记",
    },
    {
      id: 102,
      deckId: 3,
      type: "cloze",
      difficulty: "standard",
      status: "review",
      prompt:
        "Linux 伙伴系统（Buddy System）用于解决外部碎片，而内核小对象分配由 [Slab / Slub] 分配器负责。",
      answer: "Slab / Slub",
      tags: ["内存", "Linux"],
      stability: 12.6,
      lapses: 2,
      dueDays: 1,
      buried: false,
      recentWrong: false,
      refTitle: "Linux 内核设计与实现摘要",
    },
    {
      id: 103,
      deckId: 4,
      type: "qa",
      difficulty: "advanced",
      status: "review",
      prompt: "为什么自旋锁（Spinlock）在单核不可抢占内核中不能盲目自旋，且持有期间不能睡眠？",
      answer:
        "单核上自旋会独占 CPU 使持锁者永远无法释放；睡眠会导致调度器切走后其他核/线程持续空转甚至死锁。",
      tags: ["并发", "内核"],
      stability: 4.1,
      lapses: 8,
      dueDays: 0,
      buried: false,
      recentWrong: true,
      refTitle: "OSTEP · 第 28 章锁",
    },
    {
      id: 104,
      deckId: 5,
      type: "single-choice",
      difficulty: "standard",
      status: "review",
      prompt: "Dijkstra 算法在存在负权边但无负权环的有向图上为什么会失效？",
      answer: "贪心出队时假设已确定的最短路径不会被后续路径松弛，负权边破坏了单调性。",
      tags: ["图论", "面试"],
      stability: 26.5,
      lapses: 1,
      dueDays: 2,
      buried: false,
      recentWrong: false,
      refTitle: "算法导论 · 单源最短路径",
    },
    {
      id: 105,
      deckId: 5,
      type: "qa",
      difficulty: "advanced",
      status: "review",
      prompt: "红黑树的 5 条性质如何共同保证最坏树高不超过 2·log₂(n+1)？",
      answer:
        "任意根到叶子的黑高相同（至少 bh），且红节点不能相邻，故最长路径最多红黑交替为 2·bh，而节点数 n ≥ 2^bh − 1。",
      tags: ["数据结构", "面试"],
      stability: 2.2,
      lapses: 11,
      dueDays: 0,
      buried: false,
      recentWrong: true,
      refTitle: "红黑树推导草稿",
    },
    {
      id: 106,
      deckId: 6,
      type: "qa",
      difficulty: "foundation",
      status: "review",
      prompt: "ephemeral 在技术文章中的常见含义与搭配？",
      answer: "短暂的、临时的，如 ephemeral port（临时端口）、ephemeral storage（临时存储）。",
      tags: ["词汇", "技术英语"],
      stability: 34.0,
      lapses: 0,
      dueDays: 5,
      buried: true,
      recentWrong: false,
      refTitle: "DDIA 英文精读生词",
    },
    {
      id: 107,
      deckId: 4,
      type: "boolean",
      difficulty: "standard",
      status: "learning",
      prompt: "CFS 完全公平调度器通过红黑树按 vruntime 排序，每次取最左节点运行。",
      answer: "正确",
      tags: ["调度", "Linux"],
      stability: 1.5,
      lapses: 3,
      dueDays: 0,
      buried: false,
      recentWrong: true,
      refTitle: "Linux 调度器读书卡片",
    },
    {
      id: 108,
      deckId: 6,
      type: "qa",
      difficulty: "standard",
      status: "new",
      prompt: "idempotent（幂等）在分布式 API 设计里的核心语义是什么？",
      answer: "同一请求重复执行一次或多次产生的系统状态结果完全一致。",
      tags: ["词汇", "分布式"],
      stability: null,
      lapses: 0,
      dueDays: 0,
      buried: false,
      recentWrong: false,
      refTitle: "Stripe API 设计笔记",
    },
  ];

  // 生成 90 天确定性预测分布（模拟已开启 Fuzz 后的自然曲线）
  function buildForecast90() {
    const out = [];
    for (let i = 0; i < 90; i++) {
      const base = i < 7 ? 26 - i * 1.4 : i < 30 ? 15 - (i - 7) * 0.25 : 8 - (i - 30) * 0.06;
      const wave = ((i * 17 + 5) % 9) - 4;
      out.push(Math.max(2, Math.round(base + wave * 0.7)));
    }
    return out;
  }

  // 生成 2,400 张虚拟列表摘要卡片（模拟大型卡库）
  function buildVirtualCards(count = 2400) {
    const topics = [
      "虚拟内存",
      "页表",
      "TCP 拥塞控制",
      "B+树索引",
      "MVCC 隔离级别",
      "LSM-Tree",
      "Raft 共识",
      "GC 写屏障",
      "epoll 红黑树",
      "HTTP/3 QUIC",
    ];
    const types = ["qa", "cloze", "single-choice", "boolean"];
    const tagsPool = ["内存", "网络", "存储", "并发", "内核", "分布式"];
    const list = [];
    for (let i = 0; i < count; i++) {
      const topic = topics[i % topics.length];
      const lapses = i % 97 === 0 ? 8 + (i % 5) : i % 11 === 0 ? 3 : i % 4 === 0 ? 1 : 0;
      const buried = i === 1 || i === 4 || i === 9;
      const dueDays = i < 42 ? 0 : i < 160 ? 1 + (i % 6) : 7 + (i % 85);
      const status =
        i % 29 === 0
          ? "suspended"
          : i % 13 === 0
            ? "new"
            : dueDays === 0 && i % 5 === 0
              ? "learning"
              : "review";
      list.push({
        id: 10000 + i,
        type: types[i % types.length],
        prompt: `#${i + 1} ${topic}：${i % 2 === 0 ? "核心不变量与边界退化条件是什么？" : "与相邻机制的权衡差异（吞吐 vs 延迟）"}`,
        tag: tagsPool[i % tagsPool.length],
        status,
        lapses,
        buried,
        dueDays,
        stability: status === "new" ? null : Number((1.2 + ((i * 7) % 90) * 0.6).toFixed(1)),
        refCount: i % 3 === 0 ? 1 : 0,
      });
    }
    return list;
  }

  const RETENTION_DATA = {
    "7d": {
      young: { pass: 46, fail: 7 },
      mature: { pass: 88, fail: 13 },
    },
    "30d": {
      young: { pass: 184, fail: 32 },
      mature: { pass: 392, fail: 49 },
    },
    all: {
      young: { pass: 612, fail: 108 },
      mature: { pass: 1420, fail: 162 },
    },
  };

  return {
    INITIAL_DECKS,
    SAMPLE_CARDS,
    FORECAST_90: buildForecast90(),
    VIRTUAL_CARDS: buildVirtualCards(2400),
    RETENTION_DATA,
    TYPE_LABELS: {
      qa: "问答",
      cloze: "填空",
      "single-choice": "单选",
      "multiple-choice": "多选",
      boolean: "判断",
    },
  };
})();

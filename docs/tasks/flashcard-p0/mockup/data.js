window.FC = window.FC || {};

(function (FC) {
  // 简化 FSRS-6 间隔估算（随保留率与学习步实时联动，供设计稿直观呈现）
  FC.estimateIntervals = function (card, cfg) {
    const r = cfg.retention;
    const scale = Math.pow(Math.log(r) / Math.log(0.9), 0.92);
    const steps = cfg.learningSteps
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    const reSteps = cfg.relearnSteps
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    const firstStep = steps[0] || "1m";
    const secondStep = steps[1] || "10m";
    const reStep = reSteps[0] || "10m";

    if (card.status === "new" || card.inLearning) {
      const stepIdx = card.stepIndex || 0;
      const goodGrad = stepIdx + 1 >= steps.length;
      const goodDays = Math.max(1, Math.min(cfg.maxInterval, Math.round(2.3 * scale)));
      const easyDays = Math.max(2, Math.min(cfg.maxInterval, Math.round(8.3 * scale)));
      return {
        again: { label: firstStep + " · 本轮重考", minutes: 1, relearn: true },
        hard: { label: secondStep + " · 本轮重考", minutes: 6, relearn: true },
        good: goodGrad
          ? { label: goodDays + " 天后" + (cfg.fuzz ? " (±)" : ""), days: goodDays, relearn: false }
          : { label: (steps[stepIdx + 1] || secondStep) + " · 本轮", minutes: 10, relearn: true },
        easy: {
          label: easyDays + " 天后" + (cfg.fuzz ? " (±)" : ""),
          days: easyDays,
          relearn: false,
        },
      };
    }

    const base = Math.max(1, card.stability || 4);
    const hardD = Math.max(1, Math.min(cfg.maxInterval, Math.round(base * 1.15 * scale)));
    const goodD = Math.max(hardD + 1, Math.min(cfg.maxInterval, Math.round(base * 2.4 * scale)));
    const easyD = Math.max(goodD + 2, Math.min(cfg.maxInterval, Math.round(base * 3.8 * scale)));
    const fuzzTag = cfg.fuzz ? " (±)" : "";
    return {
      again: { label: reStep + " · 本轮重考", minutes: 10, relearn: true },
      hard: { label: hardD + " 天后" + fuzzTag, days: hardD, relearn: false },
      good: { label: goodD + " 天后" + fuzzTag, days: goodD, relearn: false },
      easy: { label: easyD + " 天后" + fuzzTag, days: easyD, relearn: false },
    };
  };

  FC.workloadDeltaText = function (retention) {
    const pct = Math.round(
      (Math.pow(0.9 / Math.max(0.7, 1 - (retention - 0.5) * 0.4), 1.6) - 1) * 100
    );
    // 更贴合 FSRS 实测曲线：0.90=基准, 0.95≈+58%, 0.85≈-28%, 0.80≈-46%
    const ref = Math.round((Math.log(0.9) / Math.log(retention) - 1) * -100);
    const approx = Math.round((Math.pow(0.1 / (1 - retention), 0.72) - 1) * 100);
    void pct;
    void ref;
    if (Math.abs(approx) < 4) return "日均负荷基准（推荐）";
    return approx > 0 ? "日均负荷约 +" + approx + "%" : "日均负荷约 " + approx + "%";
  };

  // 宽松填空判分（忽略大小写、首尾空格、全半角标点、1 字拼写偏差）
  FC.judgeCloze = function (input, answer, alts, fuzzy) {
    const norm = s =>
      (s || "")
        .trim()
        .toLowerCase()
        .replace(/[\s\-_，,。.；;]+/g, " ");
    const val = norm(input);
    if (!val) return "wrong";
    const pool = [answer, ...(alts || [])].map(norm);
    if (pool.includes(val)) return "exact";
    if (!fuzzy) return "wrong";
    const dist = (a, b) => {
      const m = a.length,
        n = b.length;
      if (Math.abs(m - n) > 1) return 99;
      const dp = Array.from({ length: m + 1 }, (_, i) => i);
      for (let j = 1; j <= n; j++) {
        let prev = dp[0];
        dp[0] = j;
        for (let i = 1; i <= m; i++) {
          const tmp = dp[i];
          dp[i] = Math.min(dp[i] + 1, dp[i - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
          prev = tmp;
        }
      }
      return dp[m];
    };
    return pool.some(t => t.length >= 4 && dist(val, t) <= 1) ? "fuzzy" : "wrong";
  };

  FC.createInitialState = function () {
    const decks = [
      {
        id: 1,
        name: "操作系统",
        emoji: "⚙️",
        tone: "tone-2",
        desc: "进程调度、虚拟内存与文件系统核心原理",
        override: { retention: 0.92, dailyNew: 10 },
        extraNewPool: 38,
        forecast: [8, 5, 7, 4, 6, 3, 5],
      },
      {
        id: 2,
        name: "算法与复杂度",
        emoji: "📐",
        tone: "tone-1",
        desc: "动态规划、图论与均摊分析",
        override: null,
        extraNewPool: 24,
        forecast: [5, 4, 3, 6, 2, 4, 3],
      },
      {
        id: 3,
        name: "英语学术词汇",
        emoji: "📖",
        tone: "tone-3",
        desc: "论文精读与高频同义词辨析",
        override: { retention: 0.85, dailyNew: 15 },
        extraNewPool: 46,
        forecast: [6, 8, 5, 7, 9, 4, 6],
      },
      {
        id: 4,
        name: "认知与记忆",
        emoji: "🧠",
        tone: "tone-4",
        desc: "间隔重复、提取练习与元认知笔记",
        override: null,
        extraNewPool: 0,
        forecast: [2, 1, 2, 0, 1, 2, 1],
      },
    ];

    const cards = [
      {
        id: 101,
        deckId: 1,
        type: "qa",
        status: "review",
        due: "now",
        dueLabel: "已到期",
        difficulty: "standard",
        tags: ["虚拟内存", "页表"],
        stability: 6.4,
        difficultyScore: 5.8,
        reviews: 4,
        lapses: 1,
        promptText: "为什么现代操作系统普遍采用多级页表，而不是单级线性页表？",
        promptHtml: "<p>为什么现代操作系统普遍采用<b>多级页表</b>，而不是单级线性页表？</p>",
        detailHtml: "<p>以 64 位地址空间、4 KB 页大小为例思考内存占用。</p>",
        answerHtml:
          "<ul><li><b>避免为未映射地址空间分配页表项</b>：多级页表像稀疏树，只有实际用到的虚拟地址区间才分配下级页表。</li>" +
          "<li><b>内存占用对比</b>：32 位下线性页表固定占 <span class='math-inline'>2<sup>20</sup> × 4 B = 4 MB</span> / 进程；两级页表在稀疏进程中仅需数 KB。</li></ul>" +
          "<div class='math-block'>页表大小 = ∑(已分配页目录项) × 4 KB ≪ 总虚拟页数 × PTE 大小</div>",
        explanationHtml:
          "<p>代价是 TLB 未命中时需要多次访存（x86-64 为 4 次页表遍历）。可对比 <code>HugePage (2 MB)</code> 减少层级：</p>" +
          "<pre class='code-block'>CR3 → PML4 → PDPT → PD → PT → Physical Page (4 KB)</pre>",
        hint: "想想 32 位/64 位虚拟地址空间的稀疏性",
        citation: { label: "OSTEP 第 20 章 · 较小的表 · P.14", kind: "Notebook" },
        refTitle: "虚拟内存与页表笔记",
      },
      {
        id: 102,
        deckId: 1,
        type: "cloze",
        status: "new",
        due: "now",
        dueLabel: "新卡",
        difficulty: "foundation",
        tags: ["并发", "死锁"],
        stability: null,
        difficultyScore: null,
        reviews: 0,
        lapses: 0,
        promptText: "Coffman 死锁四条件：互斥、持有并等待、不可抢占与循环等待",
        blanks: [
          { id: "b1", answer: "不可抢占", alts: ["非抢占", "No preemption"], hint: "资源释放方式" },
          { id: "b2", answer: "循环等待", alts: ["环路等待", "Circular wait"], hint: "等待图结构" },
        ],
        promptRichParts: [
          {
            kind: "p",
            parts: [
              "发生死锁必须同时满足 Coffman 四个条件，除「互斥」与「持有并等待」外，还需 ",
              { blank: "b1" },
              " 和 ",
              { blank: "b2" },
              "。",
            ],
          },
          {
            kind: "code",
            text: "// 破坏「循环等待」的经典做法：按全局编号顺序加锁\nlock(min(mu_a, mu_b));\nlock(max(mu_a, mu_b));",
          },
          {
            kind: "math",
            text: "Deadlock ⟺ MutualExclusion ∧ HoldAndWait ∧ NoPreemption ∧ CircularWait",
          },
        ],
        explanationHtml:
          "<p>工程中成本最低的预防手段通常是<b>锁序（Lock Ordering）</b>，直接破坏循环等待。</p>",
        citation: { label: "并发编程讲义 · 32:18", kind: "音视频" },
        refTitle: "死锁检测与避免",
      },
      {
        id: 103,
        deckId: 2,
        type: "cloze",
        status: "review",
        due: "now",
        dueLabel: "逾期 1 天",
        difficulty: "advanced",
        tags: ["复杂度", "排序"],
        stability: 11.2,
        difficultyScore: 6.1,
        reviews: 5,
        lapses: 0,
        promptText: "基于比较的排序算法最坏时间复杂度下界为 Ω(n log n)",
        blanks: [
          { id: "b1", answer: "n!", alts: ["n 的阶乘"], hint: "决策树叶子下界" },
          {
            id: "b2",
            answer: "O(n log n)",
            alts: ["n log n", "Ω(n log n)", "nlogn"],
            hint: "斯特林近似",
          },
        ],
        promptRichParts: [
          {
            kind: "p",
            parts: [
              "任何基于两两比较的排序算法，其比较决策树至少包含 ",
              { blank: "b1" },
              " 个叶子节点；由斯特林近似 <span class='math-inline'>log₂(n!) ≈ n log₂ n − 1.44n</span>，最坏时间复杂度下界为 ",
              { blank: "b2" },
              "。",
            ],
          },
          {
            kind: "ul",
            items: [
              "归并排序、堆排序达到渐近最优下界",
              "计数排序 / 基数排序通过<b>非比较</b>突破该下界",
            ],
          },
        ],
        explanationHtml:
          "<p>二叉树高度 <span class='math-inline'>h ≥ ⌈log₂(n!)⌉</span>，故至少需要 <span class='math-inline'>Ω(n log n)</span> 次比较。</p>",
        citation: { label: "算法导论 第 8 章 · 线性时间排序", kind: "Notebook" },
        refTitle: "排序算法下界推导",
      },
      {
        id: 104,
        deckId: 1,
        type: "single-choice",
        status: "learning",
        due: "now",
        dueLabel: "学习中",
        difficulty: "standard",
        tags: ["进程调度"],
        stability: 0.4,
        difficultyScore: 7.4,
        reviews: 3,
        lapses: 2,
        promptText: "在 Linux CFS（完全公平调度器）中，红黑树的键值是哪一项？",
        promptHtml:
          "<p>在 Linux CFS（完全公平调度器）中，红黑树用于挑选下一个运行任务的键值是哪一项？</p>",
        options: [
          {
            id: "o1",
            label: "vruntime（虚拟运行时间）",
            ok: true,
            exp: "最左侧节点即最小 vruntime，保证按权重公平分配 CPU。",
          },
          {
            id: "o2",
            label: "静态优先级 nice 值",
            ok: false,
            exp: "nice 值决定权重，用来缩放 vruntime 增长速率，本身不是红黑树键值。",
          },
          {
            id: "o3",
            label: "进程剩余时间片（timeslice）",
            ok: false,
            exp: "CFS 取消了固定时间片队列。",
          },
          { id: "o4", label: "进程等待队列长度", ok: false },
        ],
        explanationHtml:
          "<p>权重越大，<code>vruntime</code> 增长越慢，在红黑树中越靠左，因此获得更多 CPU 时间。</p>",
        citation: { label: "Linux 内核调度源码导读 · L142", kind: "Notebook" },
      },
      {
        id: 105,
        deckId: 1,
        type: "boolean",
        status: "review",
        due: "later",
        dueLabel: "3 天后",
        difficulty: "foundation",
        tags: ["文件系统"],
        stability: 18.5,
        difficultyScore: 4.1,
        reviews: 6,
        lapses: 0,
        promptText: "硬链接（Hard Link）可以跨不同的文件系统挂载点创建。",
        promptHtml: "<p>硬链接（Hard Link）可以跨不同的文件系统挂载点创建。</p>",
        boolAnswer: false,
        explanationHtml:
          "<p>硬链接直接指向同一分区内的 <code>inode</code> 编号，跨文件系统无法唯一解析；跨分区必须使用符号链接（Symlink）。</p>",
      },
      {
        id: 106,
        deckId: 1,
        type: "qa",
        status: "suspended",
        due: "suspended",
        dueLabel: "已暂停",
        difficulty: "advanced",
        tags: ["虚拟内存", "待拆分"],
        stability: 2.1,
        difficultyScore: 8.6,
        reviews: 9,
        lapses: 5,
        promptText: "完整默写 x86-64 四级页表各项标志位（P/RW/US/PWT/PCD/A/D/PS/NX）的含义。",
        promptHtml: "<p>完整默写 x86-64 四级页表各项标志位的含义。</p>",
        answerHtml: "<p>该卡片知识点过密，已暂停等待拆分为单概念小卡。</p>",
        explanationHtml: "<p>建议拆分为权限位（RW/US/NX）与缓存/置换位（A/D/PWT/PCD）两张卡。</p>",
      },
      {
        id: 107,
        deckId: 3,
        type: "qa",
        status: "new",
        due: "now",
        dueLabel: "新卡",
        difficulty: "standard",
        tags: ["学术写作"],
        stability: null,
        difficultyScore: null,
        reviews: 0,
        lapses: 0,
        promptText: "「parsimonious」在科学论文语境中常用来形容什么特征？",
        promptHtml: "<p><b>parsimonious</b> 在科学论文语境中常用来形容模型或解释的什么特征？</p>",
        answerHtml:
          "<p><b>简约的、不过度复杂的</b>（符合奥卡姆剃刀原则）：用最少的参数或假设解释同样的数据。</p>",
        explanationHtml:
          "<p>例句：<i>A more parsimonious model achieves comparable accuracy with half the parameters.</i></p>",
      },
      {
        id: 108,
        deckId: 4,
        type: "qa",
        status: "review",
        due: "now",
        dueLabel: "已到期",
        difficulty: "foundation",
        tags: ["FSRS"],
        stability: 9.2,
        difficultyScore: 4.5,
        reviews: 3,
        lapses: 0,
        promptText: "FSRS 中的「稳定性 S（Stability）」具体代表什么物理含义？",
        promptHtml: "<p>FSRS 中的<b>稳定性 S（Stability）</b>具体代表什么含义？</p>",
        answerHtml:
          "<p>回忆概率（Retrievability）从 100% 衰减到 <b>90%</b> 所需要的天数。</p>" +
          "<div class='math-block'>R(t, S) = (1 + factor · t / S)<sup>−w₂₀</sup>，当 t = S 时 R = 0.9</div>",
        explanationHtml:
          "<p>稳定性越大，记忆衰减越慢；若把期望保留率从 0.90 调高到 0.95，同等稳定性下安排的复习间隔会缩短。</p>",
      },
    ];

    // 26 周（半年）确定性伪随机热力图数据
    const heat = [];
    const totalDays = 26 * 7;
    let seed = 42;
    for (let i = 0; i < totalDays; i++) {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      const r = seed / 4294967296;
      const recentBoost = i > totalDays - 15 ? 0.35 : 0;
      const count = r + recentBoost < 0.28 ? 0 : Math.floor((r + recentBoost) * 34);
      const d = new Date(2026, 11, 10 - (totalDays - 1 - i));
      heat.push({
        idx: i,
        label: d.getMonth() + 1 + "月" + d.getDate() + "日",
        count: i === totalDays - 1 ? 12 : count,
        good: Math.round(count * 0.72),
        again: Math.max(0, count - Math.round(count * 0.72)),
      });
    }

    return {
      scene: "overview",
      mode: "light",
      activeDeckId: null,
      statsOpen: false,
      heatSelected: totalDays - 1,
      extraNewAdded: 0,
      schedule: {
        scope: "global", // "global" | deckId
        dailyNew: 20,
        dailyReview: 200,
        order: "review-first", // review-first | mix | new-first
        dayCutoff: "04:00",
        learningSteps: "1m, 10m",
        relearnSteps: "10m",
        retention: 0.9,
        fuzz: true,
        maxInterval: 365,
      },
      deckFilter: {
        status: "all",
        type: "all",
        tag: "all",
        difficulty: "all",
        sort: "due",
        search: "",
      },
      batchMode: false,
      selectedIds: new Set(),
      review: null,
      clozeMode: "type", // "type" | "reveal"
      fuzzyCloze: true,
      modal: null, // null | { kind: "schedule" | "editor" | "batch-tag" | "batch-move", ... }
      decks,
      cards,
      heat,
      mobile: {
        revIndex: 0,
        flipped: false,
        queue: [101, 102, 104],
        history: [],
        sheet: null, // null | "rev-menu" | "card-menu"
        deckStatus: "all",
        deckCardMenuId: null,
        swipeHint: "",
      },
    };
  };
})(window.FC);

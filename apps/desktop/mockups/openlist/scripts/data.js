(function () {
  const root = (window.OpenListMockup = window.OpenListMockup || {});

  const SERVER = {
    url: "https://pan.home-lab.dev",
    hostLabel: "pan.home-lab.dev",
    username: "admin",
    roleLabel: "管理员",
    authModeLabel: "访问令牌",
    version: "OpenList v4.1",
    mounts: ["阿里云盘", "夸克网盘", "NAS 本地影音", "私密课程库"],
    lastVerified: "刚刚验证通过",
  };

  /* 模拟 OpenList 多存储挂载目录树 */
  const DIRECTORIES = {
    "/": {
      path: "/",
      name: "根目录",
      parent: null,
      items: [
        {
          id: "m-ali",
          type: "mount",
          path: "/阿里云盘",
          name: "阿里云盘",
          driver: "阿里云盘 Open",
          updatedAt: "2026-12-06",
          ts: 1765010000,
        },
        {
          id: "m-nas",
          type: "mount",
          path: "/NAS 本地影音",
          name: "NAS 本地影音",
          driver: "本地存储 · NAS",
          updatedAt: "2026-12-05",
          ts: 1764920000,
        },
        {
          id: "m-priv",
          type: "mount",
          path: "/私密课程库",
          name: "私密课程库",
          driver: "WebDAV · 需密码",
          locked: true,
          updatedAt: "2026-12-04",
          ts: 1764830000,
        },
        {
          id: "m-docs",
          type: "folder",
          path: "/讲义与文档",
          name: "讲义与文档",
          countLabel: "仅含 PDF / 文档",
          updatedAt: "2026-12-01",
          ts: 1764560000,
        },
        {
          id: "m-empty",
          type: "folder",
          path: "/临时目录",
          name: "临时目录",
          countLabel: "空目录",
          updatedAt: "2026-11-22",
          ts: 1763800000,
        },
      ],
    },
    "/阿里云盘": {
      path: "/阿里云盘",
      name: "阿里云盘",
      parent: "/",
      provider: "阿里云盘 Open",
      hasMore: true,
      items: [
        {
          id: "f-arch",
          type: "folder",
          path: "/阿里云盘/系统架构公开课",
          name: "系统架构公开课",
          countLabel: "4 个视频 · 含外挂字幕",
          updatedAt: "2026-12-06",
          ts: 1765000000,
        },
        {
          id: "v-a1",
          type: "video",
          path: "/阿里云盘/数据库内核导论.mp4",
          name: "数据库内核导论.mp4",
          size: "1.42 GB",
          sizeBytes: 1524713000,
          updatedAt: "2026-12-05",
          ts: 1764910000,
          hasSub: true,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘",
        },
        {
          id: "v-a2",
          type: "video",
          path: "/阿里云盘/编译原理精讲 · 词法与语法分析.mkv",
          name: "编译原理精讲 · 词法与语法分析.mkv",
          size: "1.95 GB",
          sizeBytes: 2093796000,
          updatedAt: "2026-12-03",
          ts: 1764730000,
          hasSub: false,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘",
        },
        {
          id: "a-a1",
          type: "audio",
          path: "/阿里云盘/架构师访谈 · 存储演进.m4a",
          name: "架构师访谈 · 存储演进.m4a",
          size: "58.4 MB",
          sizeBytes: 61236000,
          updatedAt: "2026-12-02",
          ts: 1764650000,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘",
        },
      ],
      moreItems: [
        {
          id: "v-a3",
          type: "video",
          path: "/阿里云盘/操作系统调度机制解析.mp4",
          name: "操作系统调度机制解析.mp4",
          size: "1.18 GB",
          sizeBytes: 1267000000,
          updatedAt: "2026-11-29",
          ts: 1764380000,
          hasSub: true,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘",
        },
        {
          id: "v-a4",
          type: "video",
          path: "/阿里云盘/网络协议栈性能剖析.mp4",
          name: "网络协议栈性能剖析.mp4",
          size: "960 MB",
          sizeBytes: 1006632000,
          updatedAt: "2026-11-26",
          ts: 1764120000,
          hasSub: false,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘",
        },
      ],
    },
    "/阿里云盘/系统架构公开课": {
      path: "/阿里云盘/系统架构公开课",
      name: "系统架构公开课",
      parent: "/阿里云盘",
      provider: "阿里云盘 Open",
      items: [
        {
          id: "v-s1",
          type: "video",
          path: "/阿里云盘/系统架构公开课/Lec01-分布式共识与日志复制.mp4",
          name: "Lec01-分布式共识与日志复制.mp4",
          size: "1.12 GB",
          sizeBytes: 1202590000,
          updatedAt: "2026-12-06",
          ts: 1764990000,
          hasSub: true,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘/系统架构公开课",
        },
        {
          id: "v-s2",
          type: "video",
          path: "/阿里云盘/系统架构公开课/Lec02-分片与再平衡实战.mp4",
          name: "Lec02-分片与再平衡实战.mp4",
          size: "1.28 GB",
          sizeBytes: 1374389000,
          updatedAt: "2026-12-05",
          ts: 1764900000,
          hasSub: true,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘/系统架构公开课",
        },
        {
          id: "v-s3",
          type: "video",
          path: "/阿里云盘/系统架构公开课/Lec03-多活容灾与一致性权衡.mkv",
          name: "Lec03-多活容灾与一致性权衡.mkv",
          size: "1.64 GB",
          sizeBytes: 1760936000,
          updatedAt: "2026-12-04",
          ts: 1764810000,
          hasSub: false,
          provider: "阿里云盘 Open",
          dirPath: "/阿里云盘/系统架构公开课",
        },
      ],
    },
    "/NAS 本地影音": {
      path: "/NAS 本地影音",
      name: "NAS 本地影音",
      parent: "/",
      provider: "本地存储 · NAS",
      items: [
        {
          id: "v-n1",
          type: "video",
          path: "/NAS 本地影音/WWDC26 渲染管线深入讲解.mp4",
          name: "WWDC26 渲染管线深入讲解.mp4",
          size: "2.36 GB",
          sizeBytes: 2534030000,
          updatedAt: "2026-12-05",
          ts: 1764920000,
          hasSub: true,
          provider: "本地存储 · NAS",
          dirPath: "/NAS 本地影音",
        },
        {
          id: "a-n1",
          type: "audio",
          path: "/NAS 本地影音/对话工具作者 · 慢软件的价值.m4a",
          name: "对话工具作者 · 慢软件的价值.m4a",
          size: "82.6 MB",
          sizeBytes: 86612000,
          updatedAt: "2026-12-05",
          ts: 1764915000,
          provider: "本地存储 · NAS",
          dirPath: "/NAS 本地影音",
        },
        {
          id: "a-n2",
          type: "audio",
          path: "/NAS 本地影音/古典吉他无损选集 · 巴赫组曲.flac",
          name: "古典吉他无损选集 · 巴赫组曲.flac",
          size: "312 MB",
          sizeBytes: 327155000,
          updatedAt: "2026-12-03",
          ts: 1764740000,
          provider: "本地存储 · NAS",
          dirPath: "/NAS 本地影音",
        },
        {
          id: "a-n3",
          type: "audio",
          path: "/NAS 本地影音/英语精听材料 · 经济学人 12 月刊.mp3",
          name: "英语精听材料 · 经济学人 12 月刊.mp3",
          size: "46.8 MB",
          sizeBytes: 49073000,
          updatedAt: "2026-12-01",
          ts: 1764570000,
          provider: "本地存储 · NAS",
          dirPath: "/NAS 本地影音",
        },
      ],
    },
    "/私密课程库": {
      path: "/私密课程库",
      name: "私密课程库",
      parent: "/",
      provider: "WebDAV",
      password: "2026",
      items: [
        {
          id: "v-p1",
          type: "video",
          path: "/私密课程库/内部架构评审录像 · Q4.mp4",
          name: "内部架构评审录像 · Q4.mp4",
          size: "840 MB",
          sizeBytes: 880803000,
          updatedAt: "2026-12-04",
          ts: 1764820000,
          hasSub: false,
          provider: "WebDAV",
          dirPath: "/私密课程库",
        },
        {
          id: "a-p1",
          type: "audio",
          path: "/私密课程库/产品战略闭门讨论录音.m4a",
          name: "产品战略闭门讨论录音.m4a",
          size: "64.2 MB",
          sizeBytes: 67318000,
          updatedAt: "2026-12-02",
          ts: 1764660000,
          provider: "WebDAV",
          dirPath: "/私密课程库",
        },
      ],
    },
    "/讲义与文档": {
      path: "/讲义与文档",
      name: "讲义与文档",
      parent: "/",
      otherFileCount: 8,
      items: [],
    },
    "/临时目录": {
      path: "/临时目录",
      name: "临时目录",
      parent: "/",
      otherFileCount: 0,
      items: [],
    },
  };

  const LINK_SAMPLES = {
    video: {
      url: "https://pan.home-lab.dev/阿里云盘/系统架构公开课/Lec01-分布式共识与日志复制.mp4",
      item: {
        id: "v-s1",
        type: "video",
        name: "Lec01-分布式共识与日志复制.mp4",
        path: "/阿里云盘/系统架构公开课/Lec01-分布式共识与日志复制.mp4",
        size: "1.12 GB",
        provider: "阿里云盘 Open",
        hasSub: true,
      },
    },
    audio: {
      url: "https://pan.home-lab.dev/d/NAS%20本地影音/对话工具作者%20·%20慢软件的价值.m4a",
      item: {
        id: "a-n1",
        type: "audio",
        name: "对话工具作者 · 慢软件的价值.m4a",
        path: "/NAS 本地影音/对话工具作者 · 慢软件的价值.m4a",
        size: "82.6 MB",
        provider: "本地存储 · NAS",
        hasSub: false,
      },
    },
  };

  const STREAM_MODE_OPTIONS = [
    { value: "direct", label: "直链优先（推荐）" },
    { value: "proxy", label: "经 OpenList 服务中转" },
  ];

  const ROOT_PATH_OPTIONS = [
    { value: "/", label: "/（全部挂载目录）" },
    { value: "/阿里云盘", label: "/阿里云盘" },
    { value: "/NAS 本地影音", label: "/NAS 本地影音" },
  ];

  const SORT_OPTIONS = [
    { value: "updated", label: "按修改时间" },
    { value: "name", label: "按名称排序" },
    { value: "size", label: "按文件大小" },
  ];

  /* Tab 3: OpenList Picker 全状态矩阵（10 态） */
  const PICKER_STATES = [
    {
      id: "unconfigured",
      title: "1. 未配置服务（原地连接）",
      badge: "首次",
      badgeTone: "warn",
      summary:
        "首次使用时无需跳出选片弹窗，直接填写自托管 OpenList 地址与认证方式，连接成功后即自动打开根目录。",
    },
    {
      id: "offline",
      title: "2. 服务不可达 / 已离线",
      badge: "离线",
      badgeTone: "danger",
      summary:
        "OpenList 常见于本机或局域网 NAS 运行；服务未启动或网络断开时给出明确排查提示，支持重试或修改地址。",
    },
    {
      id: "auth-expired",
      title: "3. 认证失效 / 令牌过期",
      badge: "401",
      badgeTone: "danger",
      summary:
        "保留当前目录路径，顶部提示重新验证；支持弹窗内原地重新输入密码/令牌或前往插件设置。",
    },
    {
      id: "folder-locked",
      title: "4. 加密目录（需访问密码）",
      badge: "密码",
      badgeTone: "warn",
      summary:
        "进入带元信息密码的目录时内联弹出密码解锁卡片，解锁后本会话自动记住，返回上一级可随时切回其他目录。",
    },
    {
      id: "search-disabled",
      title: "5. 服务端未开启索引搜索",
      badge: "降级",
      badgeTone: "warn",
      summary:
        "OpenList 默认可关闭全文索引；检测到未开启索引时给出温和提示，一键降级为「筛选当前目录文件名」。",
    },
    {
      id: "loading",
      title: "6. 目录加载中（骨架屏）",
      badge: "加载",
      badgeTone: "",
      summary:
        "固定 344px 列表区高度，左侧图标贴齐、右侧尾槽对齐的暖纸骨架行，切换挂载目录不跳动。",
    },
    {
      id: "empty-or-filtered",
      title: "7. 空目录 / 无匹配媒体",
      badge: "空态",
      badgeTone: "",
      summary:
        "区分「目录为空」与「目录内仅有 PDF/文档等其他格式」，并提供返回上一级与强制刷新缓存按钮。",
    },
    {
      id: "storage-error",
      title: "8. 底层挂载存储异常",
      badge: "挂载",
      badgeTone: "danger",
      summary:
        "OpenList 本身在线，但所挂载的某个网盘（如夸克/阿里）上游令牌失效或限流时，支持强制刷新缓存或退回根目录换用其他挂载。",
    },
    {
      id: "load-more",
      title: "9. 分页加载更多 / 触底失败",
      badge: "分页",
      badgeTone: "warn",
      summary: "已有列表与已勾选项保持不动，仅在列表末尾呈现加载态或行内重试条。",
    },
    {
      id: "submit-state",
      title: "10. 提交锁定态 / 校验失败保留勾选",
      badge: "提交",
      badgeTone: "warn",
      summary:
        "批量提交读取元信息期间锁定关闭；若个别文件已移动或不可读，保留全部勾选并标红异常项，取消异常项即可重试。",
    },
  ];

  function collectAllMedia(mediaType) {
    const all = [];
    Object.values(DIRECTORIES).forEach(dir => {
      if (dir.password) return;
      (dir.items || []).forEach(item => {
        if (item.type === mediaType) all.push(item);
      });
      (dir.moreItems || []).forEach(item => {
        if (item.type === mediaType) all.push(item);
      });
    });
    return all;
  }

  root.data = {
    SERVER,
    DIRECTORIES,
    LINK_SAMPLES,
    STREAM_MODE_OPTIONS,
    ROOT_PATH_OPTIONS,
    SORT_OPTIONS,
    PICKER_STATES,
    collectAllMedia,
  };
})();

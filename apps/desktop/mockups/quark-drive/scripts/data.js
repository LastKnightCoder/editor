(function () {
  const root = (window.QuarkMockup = window.QuarkMockup || {});

  const ACCOUNT = {
    nickname: "阿远",
    avatarText: "远",
    tier: "SVIP 会员",
    usedLabel: "1.42 TB",
    totalLabel: "6 TB",
    percent: 24,
    lastVerified: "刚刚验证",
  };

  /* 模拟夸克网盘多级目录（同时包含视频、音频、普通文档、违规不可选文件与分页项） */
  const FOLDERS = {
    root: {
      id: "root",
      name: "全部文件",
      parentId: null,
      items: [
        {
          id: "f-courses",
          type: "folder",
          name: "学习课程",
          countLabel: "4 个文件夹 · 2 个视频",
          updatedAt: "2026-12-05",
          ts: 1764920000,
        },
        {
          id: "f-podcast",
          type: "folder",
          name: "播客与有声书",
          countLabel: "5 个音频",
          updatedAt: "2026-12-04",
          ts: 1764840000,
        },
        {
          id: "f-share",
          type: "folder",
          name: "来自：分享",
          countLabel: "3 项",
          updatedAt: "2026-12-03",
          ts: 1764750000,
        },
        {
          id: "f-docs",
          type: "folder",
          name: "课件与讲义",
          countLabel: "仅含 PDF / 文档",
          updatedAt: "2026-11-29",
          ts: 1764400000,
        },
        {
          id: "f-empty",
          type: "folder",
          name: "待整理素材",
          countLabel: "空文件夹",
          updatedAt: "2026-11-20",
          ts: 1763600000,
        },
        {
          id: "v-root-1",
          type: "video",
          name: "2026 年度产品设计复盘会.mp4",
          duration: "48:12",
          size: "1.18 GB",
          sizeBytes: 1267000000,
          updatedAt: "2026-12-06",
          ts: 1765000000,
          path: "全部文件",
        },
        {
          id: "a-root-1",
          type: "audio",
          name: "用户访谈录音 · 12月第一批.m4a",
          duration: "36:40",
          size: "42.6 MB",
          sizeBytes: 44669000,
          updatedAt: "2026-12-06",
          ts: 1764990000,
          path: "全部文件",
        },
      ],
    },
    "f-courses": {
      id: "f-courses",
      name: "学习课程",
      parentId: "root",
      hasMore: true,
      items: [
        {
          id: "f-sys",
          type: "folder",
          name: "系统设计公开课",
          countLabel: "6 个视频",
          updatedAt: "2026-12-05",
          ts: 1764910000,
        },
        {
          id: "v-c-1",
          type: "video",
          name: "01. 分布式存储基础与副本一致性.mp4",
          duration: "54:20",
          size: "1.36 GB",
          sizeBytes: 1460000000,
          updatedAt: "2026-12-04",
          ts: 1764820000,
          path: "全部文件 / 学习课程",
        },
        {
          id: "v-c-2",
          type: "video",
          name: "02. LSM-Tree 与写放大优化实战.mkv",
          duration: "01:02:15",
          size: "1.82 GB",
          sizeBytes: 1954000000,
          updatedAt: "2026-12-03",
          ts: 1764730000,
          path: "全部文件 / 学习课程",
        },
        {
          id: "v-c-ban",
          type: "video",
          name: "03. 第三方录屏合集（版权受限）.mp4",
          duration: "41:08",
          size: "960 MB",
          sizeBytes: 1006000000,
          updatedAt: "2026-12-02",
          ts: 1764650000,
          banned: true,
          bannedReason: "文件暂不可用（夸克侧限制播放）",
          path: "全部文件 / 学习课程",
        },
        {
          id: "a-c-1",
          type: "audio",
          name: "课程导读音频 · 如何做专题笔记.mp3",
          duration: "18:05",
          size: "26.4 MB",
          sizeBytes: 27682000,
          updatedAt: "2026-12-01",
          ts: 1764560000,
          path: "全部文件 / 学习课程",
        },
      ],
      moreItems: [
        {
          id: "v-c-3",
          type: "video",
          name: "04. 事务隔离级别与 MVCC 拆解.mp4",
          duration: "58:44",
          size: "1.51 GB",
          sizeBytes: 1621000000,
          updatedAt: "2026-11-30",
          ts: 1764470000,
          path: "全部文件 / 学习课程",
        },
        {
          id: "v-c-4",
          type: "video",
          name: "05. Raft 共识协议与日志压缩.mp4",
          duration: "01:11:09",
          size: "2.04 GB",
          sizeBytes: 2190000000,
          updatedAt: "2026-11-28",
          ts: 1764300000,
          path: "全部文件 / 学习课程",
        },
      ],
    },
    "f-sys": {
      id: "f-sys",
      name: "系统设计公开课",
      parentId: "f-courses",
      items: [
        {
          id: "v-s-1",
          type: "video",
          name: "Lec01 - 高可用网关架构演进.mp4",
          duration: "46:32",
          size: "890 MB",
          sizeBytes: 933000000,
          updatedAt: "2026-12-05",
          ts: 1764900000,
          path: "全部文件 / 学习课程 / 系统设计公开课",
        },
        {
          id: "v-s-2",
          type: "video",
          name: "Lec02 - 热点缓存与限流降级.mp4",
          duration: "51:10",
          size: "1.04 GB",
          sizeBytes: 1116000000,
          updatedAt: "2026-12-04",
          ts: 1764810000,
          path: "全部文件 / 学习课程 / 系统设计公开课",
        },
        {
          id: "v-s-3",
          type: "video",
          name: "Lec03 - 消息队列削峰与顺序消费.mp4",
          duration: "49:55",
          size: "978 MB",
          sizeBytes: 1025000000,
          updatedAt: "2026-12-03",
          ts: 1764720000,
          path: "全部文件 / 学习课程 / 系统设计公开课",
        },
      ],
    },
    "f-podcast": {
      id: "f-podcast",
      name: "播客与有声书",
      parentId: "root",
      items: [
        {
          id: "a-p-1",
          type: "audio",
          name: "EP142 对话软件工具作者：慢软件的价值.m4a",
          duration: "01:14:22",
          size: "86.2 MB",
          sizeBytes: 90387000,
          updatedAt: "2026-12-04",
          ts: 1764830000,
          path: "全部文件 / 播客与有声书",
        },
        {
          id: "a-p-2",
          type: "audio",
          name: "EP143 个人知识管理与检索习惯.mp3",
          duration: "52:18",
          size: "61.5 MB",
          sizeBytes: 64487000,
          updatedAt: "2026-12-02",
          ts: 1764660000,
          path: "全部文件 / 播客与有声书",
        },
        {
          id: "a-p-3",
          type: "audio",
          name: "深度工作 · 有声书精选（上）.flac",
          duration: "43:09",
          size: "218 MB",
          sizeBytes: 228589000,
          updatedAt: "2026-11-30",
          ts: 1764480000,
          path: "全部文件 / 播客与有声书",
        },
        {
          id: "a-p-ban",
          type: "audio",
          name: "已下架音频节目备份.mp3",
          duration: "29:40",
          size: "34.1 MB",
          sizeBytes: 35756000,
          updatedAt: "2026-11-26",
          ts: 1764120000,
          banned: true,
          bannedReason: "文件暂不可用（原文件已失效）",
          path: "全部文件 / 播客与有声书",
        },
      ],
    },
    "f-share": {
      id: "f-share",
      name: "来自：分享",
      parentId: "root",
      items: [
        {
          id: "v-sh-1",
          type: "video",
          name: "设计评审录像 · 信息架构改版.mp4",
          duration: "32:18",
          size: "612 MB",
          sizeBytes: 641728000,
          updatedAt: "2026-12-03",
          ts: 1764740000,
          path: "全部文件 / 来自：分享",
        },
        {
          id: "a-sh-1",
          type: "audio",
          name: "圆桌沙龙完整录音.m4a",
          duration: "01:05:11",
          size: "74.8 MB",
          sizeBytes: 78433000,
          updatedAt: "2026-12-01",
          ts: 1764550000,
          path: "全部文件 / 来自：分享",
        },
      ],
    },
    "f-docs": {
      id: "f-docs",
      name: "课件与讲义",
      parentId: "root",
      otherFileCount: 6,
      items: [],
    },
    "f-empty": {
      id: "f-empty",
      name: "待整理素材",
      parentId: "root",
      otherFileCount: 0,
      items: [],
    },
  };

  /* 模拟分享链接解析包 */
  const SHARE_PACKAGES = {
    "8f3a92c1": {
      title: "「计算机体系结构精讲 · 2026 秋」",
      author: "来自 林老师 的分享",
      needCode: true,
      passcode: "q7k2",
      items: [
        {
          id: "sh-v-1",
          type: "video",
          name: "第 1 讲：指令流水线与冒险处理.mp4",
          duration: "56:14",
          size: "1.24 GB",
        },
        {
          id: "sh-v-2",
          type: "video",
          name: "第 2 讲：多级缓存与一致性协议.mp4",
          duration: "49:42",
          size: "1.08 GB",
        },
        {
          id: "sh-v-3",
          type: "video",
          name: "第 3 讲：虚拟内存与页表设计.mp4",
          duration: "53:05",
          size: "1.16 GB",
        },
        {
          id: "sh-a-1",
          type: "audio",
          name: "课后答疑精选录音.m4a",
          duration: "24:30",
          size: "28.4 MB",
        },
      ],
    },
    "4d1e70ab": {
      title: "「播客制作与声音后期工作流」",
      author: "来自 声音实验室 的分享",
      needCode: false,
      passcode: "",
      items: [
        {
          id: "sh2-a-1",
          type: "audio",
          name: "01. 房间声学处理与降噪示范.wav",
          duration: "22:15",
          size: "184 MB",
        },
        {
          id: "sh2-a-2",
          type: "audio",
          name: "02. 人声均衡与响度标准化.mp3",
          duration: "31:40",
          size: "44.2 MB",
        },
        {
          id: "sh2-v-1",
          type: "video",
          name: "实操录屏：多轨混音模板演示.mp4",
          duration: "28:12",
          size: "520 MB",
        },
      ],
    },
  };

  const SAVE_DEST_OPTIONS = [
    { value: "全部文件 / 来自：分享", label: "全部文件 / 来自：分享" },
    { value: "全部文件 / 学习课程", label: "全部文件 / 学习课程" },
    { value: "全部文件 / 播客与有声书", label: "全部文件 / 播客与有声书" },
    { value: "全部文件", label: "全部文件（根目录）" },
  ];

  const PLAY_MODE_OPTIONS = [
    { value: "transcode", label: "流畅转码（推荐）" },
    { value: "original", label: "原画直链" },
  ];

  const QUALITY_OPTIONS = [
    { value: "1080p", label: "1080P 超清" },
    { value: "720p", label: "720P 高清" },
    { value: "480p", label: "480P 流畅" },
    { value: "auto", label: "最高可用" },
  ];

  const PICKER_QUALITY_OPTIONS = [
    { value: "1080p", label: "1080P · 流畅转码" },
    { value: "720p", label: "720P · 省流" },
    { value: "480p", label: "480P · 极速" },
    { value: "original", label: "原画直链" },
  ];

  const SORT_OPTIONS = [
    { value: "updated", label: "按修改时间" },
    { value: "name", label: "按名称排序" },
    { value: "size", label: "按文件大小" },
  ];

  /* Tab 3: Picker 全状态矩阵（10 个核心边界态） */
  const PICKER_STATES = [
    {
      id: "unauth",
      title: "1. 未登录（弹窗内原地登录）",
      badge: "鉴权",
      badgeTone: "warn",
      summary:
        "无需打断选片跳去设置页；直接在 Picker 内扫码或粘贴 Cookie，登录成功即自动进入文件列表。",
    },
    {
      id: "expired",
      title: "2. 登录态已过期",
      badge: "401",
      badgeTone: "danger",
      summary:
        "保留当前目录路径与搜索条件，顶部提示登录已失效，支持弹窗内原地重新扫码或跳往设置页。",
    },
    {
      id: "loading",
      title: "3. 列表加载中（骨架屏）",
      badge: "加载",
      badgeTone: "",
      summary: "固定 332px 列表区高度，用暖纸骨架行占位，避免切目录或搜索时弹窗高度跳动。",
    },
    {
      id: "empty-folder",
      title: "4. 空文件夹",
      badge: "空态",
      badgeTone: "",
      summary: "目录内没有任何文件或子目录，提供“返回上一级”和“刷新”快捷操作。",
    },
    {
      id: "no-media",
      title: "5. 目录无匹配媒体",
      badge: "过滤",
      badgeTone: "",
      summary: "区分“真为空”与“有其他文档但无视频/音频”，明确告知已过滤无关格式，减少用户困惑。",
    },
    {
      id: "no-search",
      title: "6. 搜索无结果",
      badge: "搜索",
      badgeTone: "",
      summary: "展示未找到对应关键词的媒体文件，一键清空关键词即可无缝回到原目录。",
    },
    {
      id: "network-error",
      title: "7. 网络异常 / 请求限流",
      badge: "异常",
      badgeTone: "danger",
      summary: "保留当前路径与关键词，用克制的错误提示加“重新加载”按钮恢复，不清空页面结构。",
    },
    {
      id: "load-more",
      title: "8. 分页加载更多 / 触底失败",
      badge: "分页",
      badgeTone: "warn",
      summary: "已有列表与已勾选项保持不动，仅在列表底部展示加载中或行内重试条，不打断已选结果。",
    },
    {
      id: "submitting",
      title: "9. 转存 / 提交中（锁定防误关）",
      badge: "锁定",
      badgeTone: "warn",
      summary: "分享链接转存或批量提交期间锁定弹窗关闭与操作控件，底部清晰展示当前步骤进度。",
    },
    {
      id: "submit-error",
      title: "10. 转存 / 提交失败（保留勾选项）",
      badge: "回退",
      badgeTone: "danger",
      summary:
        "如网盘容量不足或个别文件异常，弹窗不关闭、已选项完整保留，顶部红底提示原因，可取消异常项后直接重试。",
    },
  ];

  function collectAllMedia(mediaType) {
    const all = [];
    Object.values(FOLDERS).forEach(folder => {
      (folder.items || []).forEach(item => {
        if (item.type === mediaType) all.push(item);
      });
      (folder.moreItems || []).forEach(item => {
        if (item.type === mediaType) all.push(item);
      });
    });
    return all;
  }

  root.data = {
    ACCOUNT,
    FOLDERS,
    SHARE_PACKAGES,
    SAVE_DEST_OPTIONS,
    PLAY_MODE_OPTIONS,
    QUALITY_OPTIONS,
    PICKER_QUALITY_OPTIONS,
    SORT_OPTIONS,
    PICKER_STATES,
    collectAllMedia,
  };
})();

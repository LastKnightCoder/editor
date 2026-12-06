# 在线视频流式播放与目录选片

目标：将桌面端视频来源协议从“仅粘贴链接 + 先整片下载落盘再播放”扩展为“支持目录浏览选片 + 在线流式秒开（HTTP Range / HLS）”，作为与具体平台解耦的宿主通用能力；以夸克网盘与 OpenList 作为首批验证插件，打通在 Tau 中浏览、收藏并观看网盘/NAS 电影与长视频的完整闭环。

设计稿：

- 宿主通用流式播放（已完成）：[/apps/desktop/mockups/online-video-streaming/playback.html](/apps/desktop/mockups/online-video-streaming/playback.html)
- 选片插件槽位协议（新定稿方向）：[/apps/desktop/mockups/online-video-streaming/picker-protocol.html](/apps/desktop/mockups/online-video-streaming/picker-protocol.html)
- 早期全量远景稿（含旧 `browse` 方案参考）：[/apps/desktop/mockups/online-video-streaming/index.html](/apps/desktop/mockups/online-video-streaming/index.html)

## 现状

- **播放与缓存强绑定**：SDK（[packages/plugins/src/video.ts](/packages/plugins/src/video.ts)）的 `VideoPlaybackSource` 只有 `file` / `split` / `extract` 三种形态；渲染端 [useOnlineVideo.ts](/apps/desktop/src/hooks/useOnlineVideo.ts) 每次取源都调用主进程 [online-video-cache.ts](/apps/desktop/src-electron/main/modules/online-video-cache.ts) 将整文件下载落盘为 `${id}.mp4` 后再交给 [VideoPlayer.tsx](/packages/shared/src/components/MediaPlayer/VideoPlayer.tsx) 播放。
  - 对 2 GB～20 GB 的电影/长视频：开播前必须等全片下完、快速耗尽本地缓存空间；不支持 `.m3u8`（HLS）转码流；且落盘写死 `.mp4`，网盘原盘常见的 `.mkv` / AC3 / DTS 音轨在 Chromium `<video>` 中常出现有画无声或无法解码。
  - 对比宿主现有音频方案（[packages/plugins/src/audio.ts](/packages/plugins/src/audio.ts)）：音频已经实现“播放走在线流、转录/波形按需缓存”，视频尚未解耦。
- **选片仅支持粘贴 URL**：现有 5 处视频入口（音视频库 `MediaAddDialog`、项目树 `useVideoHandlers`、编辑器 `videoProviders`、白板 `VideoSelectorModal`、学习空间 `AddResourceModal`）共用 [OnlineVideoSelectModal](/apps/desktop/src/components/OnlineVideoSelectModal/index.tsx)，只接受用户粘贴一条网页 URL 并调用 `matches(url)` → `resolve(url)`。
  - 对网盘（夸克、百度）、OpenList、WebDAV、NAS、Emby 等个人媒体库：视频按文件夹组织，用户习惯浏览目录或搜片名点选，而非手抄链接。
- **本地端口与转发底座已就绪**：
  - 主进程已有固定监听 `127.0.0.1:24678` 的 Express 媒体服务（[server.ts](/apps/desktop/src-electron/main/modules/server.ts)）及同源校验（[server-access.ts](/apps/desktop/src-electron/main/modules/server-access.ts)）；
  - 插件侧的 `context.fetch`（[fetch-bridge.ts](/packages/plugins/src/fetch-bridge.ts)）与 `context.secrets` 已支持无 CORS 请求、自定义 `Cookie`/`Referer`/`User-Agent`、读取 `Set-Cookie` 与本机加密存凭据；
  - 视频提供方经主进程 `PluginMediaRelay`（[plugin-video.ts](/apps/desktop/src-electron/main/services/plugin-video.ts)）纯 JSON 转发，主窗口外的所有窗口共享同一份提供方状态。

## 架构分层

本方案严格拆分为两层，**宿主不包含任何网盘或具体平台代码**：

1. **宿主通用协议层（独立于网盘）**：
   - 播放层：支持 `stream`（HTTP Range 渐进流）与 `hls`（`.m3u8` 分片流），由主进程本机流式反代注入 `headers` 并在链接过期时自动续签一次；播放器按需挂载 `hls.js`；转录与索引改由按需仅抽音频轨或缓存。
   - 选片层：允许视频提供方按纯 JSON 数据契约提供 `browse`（目录浏览 + 搜索 + 分页），由宿主统一的 `OnlineVideoSelectModal` 呈现暖纸风格文件浏览器；同时兼容仅 `url`、仅 `browse`、以及 `browse + url` 混合型提供方。
   - 检验标准：把“夸克网盘”从系统中彻底移除，这套接口对 OpenList、WebDAV、NAS、Emby/Jellyfin、私有对象存储、百度网盘、乃至课程站点仍然完全成立。
2. **来源插件层（首批验证消费者）**：
   - **夸克网盘插件**（直连）：`browse` 浏览网盘目录 + `matches/resolve` 解析分享链接；`getPlayback` 默认返回 `hls` 云端转码流（兼容 MKV/DTS），可选原画 `stream`；设置页支持扫码登录或手动 Cookie。
   - **OpenList 插件**（多网盘聚合）：纯声明式配置表单填服务地址与凭证，`browse` 浏览所有已挂载网盘（百度、夸克、阿里云盘、115、本地 NAS 等），`getPlayback` 返回 `stream` 走 OpenList 代理或直链。

## SDK 协议设计

全部扩展都在 [packages/plugins/src/video.ts](/packages/plugins/src/video.ts) 上做**向后兼容的增量扩展**，旧插件（Bilibili、YouTube）零修改继续按原语义运行。

### 1. 流式播放源（`VideoPlaybackSource`）

```ts
export interface VideoStream {
  url: string;
  /** 宿主请求媒体流时附带的请求头（如 Cookie、Referer、User-Agent），不写入文档或缓存索引。 */
  headers?: Record<string, string>;
}

export type VideoPlaybackSource =
  | { kind: "file"; stream: VideoStream }
  | { kind: "split"; video: VideoStream; audio: VideoStream }
  | {
      kind: "extract";
      url: string;
      videoFormat?: string;
      audioFormat?: string;
      proxy?: string;
    }
  /** HTTP Range 渐进式流：宿主本机反代透传 Range 并注入 headers，秒开不强制落盘。 */
  | {
      kind: "stream";
      stream: VideoStream;
      /** 可选 MIME 提示，如 "video/mp4"、"video/webm" */
      mimeType?: string;
      /** 可选签名过期时间戳（Unix 毫秒）；到期前/遇 401/403 时宿主重调 getPlayback 续签。 */
      expiresAt?: number;
    }
  /** HLS 分片流（.m3u8）：宿主本机反代改写清单并代理分片，播放器按需以 hls.js 播放。 */
  | {
      kind: "hls";
      stream: VideoStream;
      expiresAt?: number;
    };
```

语义约定：

- `file` / `split` / `extract` 语义不变：由 `online-video-cache` 下载合并落盘后播放，适合中短视频与默认离线场景。
- `stream` / `hls` 默认走**在线流式播放**，不写入 `online-video-cache`；若该 `cacheKey` 已有本地离线缓存文件，宿主优先直接播本地缓存，不发网。
- 流式源在播放时若返回 `401` / `403`（如 2 小时电影播到一半签名过期），宿主在主进程后台**静默**重调一次 `getPlayback(ref)` 刷新并重试当前分片/Range 请求，**界面不暴露任何续签状态或提示**（用户完全无感知，慢时仅表现为普通缓冲）；仍失败才向播放器返回明确错误（如认证失效）交用户重试或重新登录。

### 2. 选片槽位协议（依赖倒置，替代 `matches / resolve / VideoList`）

> 架构裁决：不再由宿主在 SDK 里穷举 `resolve` / `VideoList` / `browse` 等选片数据模型，改为**宿主只负责入口菜单、外层容器壳（弹窗或 Notebook 页签槽位）与最终写入，选片 UI（粘贴链接、合集多选、目录浏览、搜索、原地扫码登录等）完全归插件的 `picker` 组件自主决定**。存量官方插件（Bilibili、YouTube）同步迁入新协议后，彻底清理宿主旧的链接解析与批量合集 UI，不留兼容层。

```ts
export interface SelectedVideoItem {
  title: string;
  cover?: string;
  /** 可选来源页面链接（如网页原链接，私有网盘文件可省略） */
  url?: string;
  /** 插件私有的可持久化引用（不含会过期的直链） */
  ref: VideoRef;
}

export interface VideoPickerSelection {
  /** 至少一项；当 multiple === false 时只允许提交一项 */
  items: readonly SelectedVideoItem[];
  /** 可选分组标题（如合集名、文件夹名；项目树批量添加时作为父文档标题） */
  groupTitle?: string;
}

export interface VideoPickerProps {
  readonly context: PluginContext;
  /** 当前已保存的视频提供方配置（如账号 Cookie、代理地址） */
  readonly config: JsonValue;
  /** 可选：允许插件在选片界面内原地完成登录并持久化配置 */
  readonly saveConfig?: (next: JsonValue) => Promise<void>;
  /** 跳转到「设置 › 插件 › 本插件设置」 */
  openSettings(): void;
  /** 当前入口是否支持一次添加多个视频（项目树 / 媒体库 / 编辑器 / Notebook 为 true，白板为 false） */
  readonly multiple: boolean;
  /** 若调用入口已有预填链接（如媒体库远程链接输入框），顺带传入 */
  readonly initialUrl?: string;
  /** 是否嵌在外部弹窗页签中（如 Notebook 添加资料页签）；插件可据此决定是否渲染「取消」按钮 */
  readonly embedded?: boolean;
  /** 锁定外层弹窗关闭（如正在解析多集或扫码登录中） */
  setLocked?(locked: boolean): void;
  /** 提交选定视频交回宿主落库/插入；宿主写入失败时 reject，插件保留当前选择 */
  onConfirm(selection: VideoPickerSelection): void | Promise<void>;
  onCancel(): void;
}

export interface VideoInstance {
  /** 稳定的缓存与去重身份（应包含清晰度，不得包含会过期的签名 URL） */
  cacheKey(ref: VideoRef): string;
  getPlayback(ref: VideoRef, signal: AbortSignal): Promise<VideoPlaybackSource>;
  getCaptions?(ref: VideoRef, signal: AbortSignal): Promise<VideoCaptions | null>;
}

export interface VideoProviderDefinition {
  id: string;
  name: string;
  icon?: PluginIcon;
  /** 选片组件：宿主在 5 处入口列出本来源，点击后挂载此组件并接收 onConfirm 结果 */
  picker: ComponentType<VideoPickerProps>;
  /** 可选弹窗外框宽度偏好（默认 "md"；目录浏览型可用 "lg"） */
  pickerSize?: "md" | "lg";
  create(config: JsonValue): VideoInstance;
}
```

边界与约定：

- **宿主 5 处入口统一**：项目树、媒体库、编辑器、白板经统一的宿主薄壳弹窗 `<OnlineVideoPickerDialog>` 承载 `picker`（含 `RecoverableBoundary` + `UiProvider` + `PluginComponentScope` + 插件停用自动关闭）；Notebook `AddResourceModal` 的「在线视频」页签内原位展示来源胶囊并直接挂载当前来源的 `picker`（`embedded: true`），避免弹窗套弹窗。
- **多窗口边界**：与 `PluginNotebookSlot` 一致，插件 `picker` 组件运行在主窗口插件运行时中；播放与字幕（`cacheKey / getPlayback / getCaptions`）继续经 `PluginMediaRelay` 跨窗口共享。
- **存量插件迁移与宿主瘦身**：同步将 `plugins/tau-plugin-bilibili` 与 `plugins/tau-plugin-youtube` 升级到 `picker` 协议后，删除宿主内 `matches` / `resolve` / `VideoList` / `OnlineVideoBatchTarget` / `useOnlineVideoResolver` / `useOnlineVideoBatch` / `VideoListRows` 以及 `AddResourceModal` 中重复的视频解析逻辑。

## 宿主模块方案

| 模块                                                                                                 | 类型     | 职责与边界                                                                                                                                                                                                      |
| :--------------------------------------------------------------------------------------------------- | :------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/plugins/src/video.ts`                                                                      | 调整     | 扩展 `VideoPlaybackSource`（`stream`/`hls`）、`VideoInstance.browse`、`VideoProviderDefinition.capabilities` 与只读类型导出。                                                                                   |
| `apps/desktop/shared/video-renderer.ts`                                                              | 调整     | 扩展 `VideoRendererRequest` 增加 `browse`（及可选 `variants`）；`VideoProviderInfo` 增加 `capabilities`；新增流会话打开/关闭契约。                                                                              |
| `apps/desktop/src/app/plugins/video-registry.ts`                                                     | 调整     | `validatePlayback` 放行并归一 `stream` / `hls`；新增 `validateBrowseResult`（截断非法项、限制单页条目数、深拷贝 `variants[].ref`）。                                                                            |
| `apps/desktop/src-electron/main/services/online-video-stream.ts`                                     | **新增** | 本机流式播放代理核心：管理内存态流会话（`token -> session`）、`stream` 的 HTTP Range 转发、`hls` 的 `.m3u8` 解析改写与分片白名单、过期后台静默单次刷新、按 `webContents` / 插件停用自动回收会话。               |
| `apps/desktop/src-electron/main/modules/server.ts`                                                   | 调整     | 挂载 `/video-stream/:token/...` 只读路由（位于 `isServableStaticPath` 拦截之前，复用 `applyCorsHeaders` 以保证同源截帧与开发期可用）。                                                                          |
| `apps/desktop/src/hooks/useOnlineVideo.ts`                                                           | 调整     | 改为先调 `online-video:resolve-playback`（或合入 `online-video-stream:open`）：已缓存/下载型源沿用 `online-video-cache` 进度流；流式源直接拿到本机反代 URL 与 `mode: "stream"                                   | "hls"`，组件卸载时关闭会话。 |
| `packages/shared/src/components/MediaPlayer/VideoPlayer.tsx`                                         | 调整     | 支持可选 `streamKind?: "file"                                                                                                                                                                                   | "stream"                     | "hls"`：当为 `hls`时动态`import("hls.js")`挂载到`<video>`，自动恢复错误与销毁实例；流式模式下默认关闭悬停 `framePreview`（避免滑进度条打爆网盘风控）。 |
| `apps/desktop/src/components/OnlineVideoSelectModal/`                                                | 调整     | 新增目录浏览视图（面包屑 + 搜索 + 文件夹/视频列表 + 无限滚动 + 单选/多选 + 内联清晰度选择 + 未登录引导）；根据 `provider.capabilities` 自动呈现“仅链接 / 仅目录 / 目录+链接双页签”；所有 5 个现有入口自动继承。 |
| `apps/desktop/src/components/VideoNotePanel/useVideoNoteTranscription.ts` 与 `online-video-cache.ts` | 调整     | 转录与 Notebook 索引需要本地音频时，若 `getPlayback` 返回 `stream`/`hls`，通过本机反代地址交 FFmpeg 仅抽取 16 kHz 单声道音频（不落盘整部电影画面），或由用户显式触发「缓存到本地」。                            |

## 主流程与伪代码

### 1. 选片与添加流程

```mermaid
flowchart TD
  A[任意入口点击来源 · 如夸克网盘 / OpenList] --> B{提供方 capabilities}
  B -- 仅 url --> U[粘贴链接态 · 现状]
  B -- 仅 browse --> D[目录浏览态 · browse root]
  B -- browse + url --> T[双页签 · 默认浏览目录 / 可切粘贴链接]
  T --> D
  T --> U
  D --> E{返回结果}
  E -- AUTH_REQUIRED --> G[原位未连接提示 + 前往插件设置]
  E -- 成功 --> L[展示文件夹与视频列表]
  L -- 点文件夹 --> D
  L -- 输入搜索词 --> S[browse search]
  S --> L
  L -- 选中 1 个视频 --> V{条目已带 variants?}
  V -- 否 --> R[resolve item.url 取清晰度]
  V -- 是 --> Q[底栏显示清晰度选择]
  R --> Q
  Q -- 点击添加 --> OK[写入标准 OnlineVideoMetaInfo]
  L -- 勾选多个 · 支持批量入口 --> B2[批量逐个确认并写入 · 复用现有进度/重试模型]
```

### 2. 流式播放与无感续签流程

```mermaid
flowchart TD
  P[打开视频笔记 / 正文视频块 / 白板视频] --> C{本地 online-video-cache 命中?}
  C -- 是 --> LOC[直接播本地缓存文件]
  C -- 否 --> GP[调插件 getPlayback ref]
  GP --> K{source.kind}
  K -- file / split / extract --> DL[走现有 online-video-cache 下载落盘后播]
  K -- stream / hls --> TOK[主进程签发内存 token 注册流会话]
  TOK --> PLAY[返回 127.0.0.1:24678/video-stream/token/...]
  PLAY --> REQ[播放器发起 Range 或 m3u8/ts 请求]
  REQ --> UP[主进程附带 stream.headers 转发上游 CDN]
  UP --> ST{上游状态码}
  ST -- 200 / 206 --> PIPE[流式 pipe 回播放器 · 秒开/拖动]
  ST -- 401 / 403 且未刷新 --> REF[后台静默重调一次 getPlayback · 界面无感知]
  REF -- 成功 --> UP
  REF -- 失败 --> ERR[返回明确错误 · 播放器显示重试 / 重新登录]
  P -- 组件卸载 / 窗口关闭 / 插件停用 --> CLOSE[销毁 token 与在途上游连接]
```

### 3. 核心反代伪代码（`online-video-stream.ts`）

```ts
// 打开播放：缓存优先，未缓存按 source.kind 分流
async function openOnlineVideoPlayback(ownerId, target, signal) {
  const cached = await getOnlineVideoCacheStatus(target, signal);
  if (cached) return { mode: "local", localPath: cached.localPath };

  const source = await pluginVideoRelay.call(
    { kind: "playback", pluginId: target.providerId, ref: target.ref },
    signal
  );
  if (source.kind !== "stream" && source.kind !== "hls") {
    return { mode: "cache-required" }; // 交由现有 ensureOnlineVideo 带进度下载
  }
  const token = randomBytes(24).toString("base64url");
  sessions.set(token, {
    token,
    ownerId,
    target,
    kind: source.kind,
    stream: source.stream,
    mimeType: source.kind === "stream" ? source.mimeType : undefined,
    expiresAt: source.expiresAt,
    hlsMap: new Map(), // segId -> 真实上游分片 URL（防止 SSRF）
  });
  const suffix = source.kind === "hls" ? "master.m3u8" : "media";
  return {
    mode: source.kind,
    token,
    url: `http://127.0.0.1:24678/video-stream/${token}/${suffix}`,
  };
}

// 转发单个 HTTP 请求（支持 Range 与单次过期续签）
async function proxyUpstream(session, upstreamUrl, req, res) {
  const attempt = async () =>
    fetch(upstreamUrl, {
      headers: {
        ...session.stream.headers,
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
      signal: abortOnClientClose(req),
    });

  let upstream = await attempt();
  if ((upstream.status === 401 || upstream.status === 403) && !session.refreshing) {
    await refreshSessionStream(session); // 重调一次 getPlayback 更新 session.stream
    upstream = await attempt();
  }
  if (!upstream.ok) return res.status(upstream.status).end();
  pipeStatusAndHeaders(upstream, res); // 透传 200/206、Content-Type/Length/Range、Accept-Ranges
  await pipeline(Readable.fromWeb(upstream.body), res);
}
```

### 4. 安全与资源边界

- **防 SSRF（禁止开放代理）**：`/video-stream/:token/...` 只转发该 `token` 对应会话登记的上游 URL；对 HLS，清单里的相对/绝对 URI 解析后登记进会话私有 `hlsMap: Map<string, string>`，改写为 `/video-stream/:token/seg/<id>`，URL 参数永不直接接受任意目标地址。
- **防凭证泄露**：`stream.headers`（含 `Cookie` / `Authorization`）只存在主进程内存会话中，不写磁盘、不进日志、不回传给渲染进程或写入文档 `metaInfo`。
- **连接与内存回收**：监听客户端 `req.on("close")` 立即中止上游 `fetch`（拖动进度条时旧 Range 请求立刻断开，不浪费带宽）；监听 `webContents` 销毁、插件停用、切换资料库清理对应全部 `token`。

## 首批验证插件蓝图

### 1. 夸克网盘插件（`tau.quark-drive`，纯 `web-v1`）

- **配置与登录**（`settings target: "video"` 自定义组件，放进宿主 `SettingsCard`）：
  - 支持「扫码登录」（CAS `uop.quark.cn` → 轮询 `getServiceTicketByQrcodeToken` → `pan.quark.cn/account/info?st=...` 经 `context.fetch` 取 `Set-Cookie`）与「手动粘贴 Cookie」两种方式；凭据保存在 `context.secrets`。
  - 每次 API 调用检查响应 `Set-Cookie` 若下发新的 `__puus`，自动静默回写更新。
  - 配置项：`preferredMode`（优先云端转码 HLS 流 / 优先原画直链）。
- **目录与链接**：
  - `capabilities: { browse: true, search: true, url: true }`；
  - `browse` 调 `drive-pc.quark.cn/1/clouddrive/file/sort`（搜索走 `/file/search`），仅返回文件夹与视频文件，条目 `variants` 给出清晰度选项（`ref` 只存 `{ fid, mode, resolution }`，不存签名直链）；
  - `matches` / `resolve` 支持粘贴 `pan.quark.cn/s/...` 分享链接（可选提示或自动转存到指定目录）。
- **播放**：
  - 默认调用 `file/v2/play` 返回 `{ kind: "hls", stream: { url: m3u8Url, headers: { Cookie, Referer: "https://pan.quark.cn/", "User-Agent": ... } }, expiresAt }`；
  - 原画模式调用 `file/download` 返回 `{ kind: "stream", stream: { url: downloadUrl, headers: ... }, expiresAt }`。

### 2. OpenList 插件（`tau.openlist`，纯 `web-v1`）

- **配置**（纯声明式 `ProviderFormView` 表单）：服务地址（如 `http://127.0.0.1:5244`）、Token / 用户名密码、默认起始路径、播放方式（本地代理流 / 302 直链）。
- **目录与播放**：
  - `capabilities: { browse: true, search: true, url: false }`；
  - `browse` 调 `/api/fs/list`（搜索走 `/api/fs/search`），`ref` 存 `{ path }`；
  - `getPlayback` 调 `/api/fs/get` 获取 `raw_url`（或拼接 `/d/<path>?sign=...`），返回 `{ kind: "stream", stream: { url, headers } }`。
  - 一个插件即可同时读取用户在 OpenList 中挂载的百度网盘、夸克网盘、阿里云盘、115 与本地 NAS。

## 已确认裁决（第一期：宿主通用流式播放）

- **分期边界**：先独立交付与网盘解耦的桌面端宿主通用流式播放能力；`browse` 目录浏览协议与夸克/OpenList 插件延后到后续阶段单独设计与实现。
- **支持范围（方案 B）**：同时覆盖视频提供方插件（`context.video` 新增 `stream` / `hls`）与直接粘贴远程视频 URL（`.m3u8` 始终走流式代理；普通远程直链关闭远程自动缓存或在右栏选「在线播放」时走流式代理）。现有添加入口保持原样不改。
- **静默刷新与界面克制**：签名过期或遇 `401`/`403` 时后台静默重调 `getPlayback` 刷新，界面不暴露任何「自动续签」状态与提示，也不呈现本机反代地址、分片会话等工程内部说明文案。
- **按需抽音频与平台范围**：流式视频在转录与 Notebook 索引时仅经本机代理交 FFmpeg 抽取临时 16 kHz 单声道音频，不污染 `online-video-cache.json`；本期聚焦桌面端（移动端保持不变）。

## 后续阶段待确认项（目录选片与首批插件）

1. **首批验证插件优先做哪一个（或两个并行）？**
   - 选项 A：先做 **OpenList 插件** 验证宿主 `browse + stream`，随后补 **夸克网盘插件** 验证 `hls + 扫码登录 + 续签`；
   - 选项 B：直接以 **夸克网盘插件** 为第一验证目标（一次跑通 `browse + url + hls + stream + 续签` 全部能力），OpenList 作为第二插件；
2. **播放中途切换清晰度是否在目录选片阶段一起支持？**
   - 继续仅在添加时选清晰度，还是在 `VideoPlayer` 底栏加清晰度切换（通过可选 `getVariants`）？
3. **音视频库与“随手看片”的关系**：
   - 统一“先从目录选片加入音视频库/项目/正文再播放”，还是在选片弹窗提供「直接观看（暂不入库）」或独立侧栏目录页？
4. **流式视频的「手动离线缓存整片」入口**：
   - 是否在后续阶段为流式视频补手动离线缓存整片入口？

## 进度

- [x] 宿主现有能力调研与网盘接入方案对比
- [x] 宿主通用流式协议与目录选片技术方案
- [x] 交互设计稿（聚焦流式播放稿 `playback.html` + 远景稿 `index.html`）
- [x] 第一期范围与 UX 裁决确认（方案 B：插件 + 远程直链流式播放、后台静默刷新、界面零工程自述）
- [x] 第一期实现与验证：SDK `stream`/`hls` + 主进程 `/video-stream` 代理 + `hls.js` + 桌面全视频载体接线 + 流式按需抽音频转录/索引
- [x] 第二期宿主与官方插件升级：依赖倒置 `VideoProviderDefinition.picker` / `AudioProviderDefinition.picker` 槽位协议 + `onlineAudio` 配置与带请求头流式代理 + 桌面音视频全入口统一重构 + 清理宿主旧 `VideoList`/URL 解析实现 + Bilibili / YouTube / 小宇宙官方插件升级
- [ ] 第三期：夸克网盘 / OpenList 等网盘直连插件实现与真实账号联调
- [ ] 任务收尾与目录退役

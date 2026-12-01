# 音频笔记

状态：进行中（方案已确认，待开始第 1 批）

目标：在项目里新增独立的「音频笔记」条目：导入或录下一段长音频，边听边读转录边记笔记，笔记里的时间点能跳回音频；用法与视频笔记一致。

设计稿：[/apps/desktop/mockups/audio-note/index.html](/apps/desktop/mockups/audio-note/index.html)（定稿版面 `listen-b.html`）

## 需求

- 来源：本地音频、远程音频地址、音频插件（`context.audio`，如小宇宙）、在 Tau 里直接录音。
- 版面同视频笔记：左栏「波形条 + 转录」，右栏多篇笔记，对话 ⌘J 停靠或抽屉。
- 波形条：解码得到的真实峰值，章节处断开，笔记刻度（时间戳 / 摘录 / 书签）钉在波形下沿；±15 秒、跳过静音、倍速。取不到峰值退成普通进度条。
- 笔记工具：时间戳 ⌘⇧T、书签 ⌘⇧B（只打点）、摘当前句 ⌘⇧U（⌘⇧E 已被正文的行内公式占用）；转录划选弹「摘到笔记 / 问 AI / 从这句播放 / 复制」。
- 转录：本地引擎，结束后可 AI 断句、AI 章节；可导入 `.srt/.vtt/.lrc`。
- 说话人区分：可选能力，默认关闭；转录完成后再分离，按时间重叠把每句归给说话人，可改名、改归属、合并。
- 录音：录音中可照常记笔记；结束后自动转录；切换页面不中断；意外退出后能恢复已录部分。不做实时出字。
- 对话：基于本段音频的转录，回答里的时间可点。
- 笔记的「在别处使用」、时间戳复制到其他文档后仍能跳回音频，与视频笔记一致。

不做：播客订阅与节目列表、跨录音的声纹库、录音时实时识别、移动端打开音频笔记（移动端只认出条目类型并提示在桌面打开）。

## 决策

- 做，导入与录音一起做。
- 版面用设计稿 B（波形条在左栏顶部），与视频笔记统一；横贯条目区的波形条（A）不采用。
- 数据独立：新建 `audio_notes` / `audio_note_item`，不并进视频笔记表。界面通过抽出共用部件保持一致，不复制代码。
- 在线来源这轮就做，走已有的音频插件接口；宿主负责缓存到本机，插件不改。
- 说话人区分做成可选能力，默认关闭；分离程序与模型不打包，首次使用时下载。
- 检索直接复用视频笔记的索引库与队列，按所属类型区分。
- 删除条目的处理与视频笔记相同：只删条目、笔记、对话与索引，不直接删音频文件。
- 录音结束后自动转录，不实时出字。

## 现状（与本任务相关的事实）

**视频笔记的结构**

- 数据：`video_notes`（`meta_info`、`transcript`、`transcript_segments`、`transcript_word_segments`、`summary`、`highlights`、`insights`）+ `video_note_item`（每篇笔记一行，`content_id` 指向正文）。项目条目 `project_item.type = 'video-note'`，`ref_id` 指向视频笔记。实体身份 kind `video-note`，删除时由触发器退役（`91_entity_identity_guards.sql`）。
- 主进程：`modules/tables/video-note.ts`（IPC：创建、更新转录、导入字幕、更新章节 `insights` 等；删除级联笔记、对话、索引）、`video-note-item.ts`、`video-source.ts`（来源所在位置与引用）。
- 界面：`ProjectView/VideoNoteView/index.tsx` 持有状态，组合 `MaterialColumn`（播放器 + 转录 + 划选工具条）、`NotesStage`（多篇笔记、时间戳 / 截帧命令、扫描正文生成刻度）、`VideoNoteChatPanel`。
- 已经与媒体无关、可直接复用的：`components/MediaTranscript/TranscriptPanel`、`useTranscriptSync`（`mediaRef` 已是 `HTMLVideoElement | HTMLAudioElement`）、`noteMarkers.ts` 的扫描逻辑、`locator.ts` 的定位注册表、`useVideoNoteChapters`（只需转录段）。
- 与视频绑死的：`VideoController`（截帧）、`useVideoPageSource` 的类型、`useVideoNoteTranscription` 取本地路径的部分、对话文案、正文节点 `video-timestamp` / `video-screenshot` 的来源 kind（`isVideoSourceRef` 只认 `video-note`）。

**音频**

- `@tau/shared` 已有 `AudioPlayer` + `Waveform` + `useAudioPeaks`：渲染进程 `decodeAudioData` 解码，只支持 30 分钟以内、峰值只存内存。没有章节和刻度插槽。
- 音频插件接口（工作区内进行中）：`resolve` 返回 `{ title, cover, author, ref }`，`getPlayback(ref)` 每次播放前给临时直链。宿主没有插件音频的本地缓存；`remote-audio-cache` 只按地址缓存普通 http 音频。
- 转录 `transcribeAudio(localPath)` 只认本地文件；whisper / Qwen 都先用 ffmpeg 转 16 kHz。ffmpeg 不随包，由 `FfmpegService` 按需下载。
- 桌面没有录长音频到文件的能力：`packages/asr/capture.ts` 只把 PCM 帧流给识别引擎；主进程没有调用 `askForMediaAccess`。移动端 `native-record` 有边录边写 + 旁路 JSON 恢复的做法可参照。
- 识别结果类型 `ASRSegment` 已有 `speakerId`，识别插件能力里已有 `speakerLabels`；本地引擎目前都不出说话人。

## 方案

### 模块总览

```mermaid
flowchart LR
  subgraph Renderer
    View[AudioNoteView<br/>页面状态]
    Strip[WaveformStrip<br/>@tau/shared]
    Col[TranscriptColumn<br/>共用]
    Notes[MediaNotesStage<br/>共用]
    Chat[MediaNoteChatPanel<br/>共用]
    Rec[recordingSession<br/>应用级单例]
  end
  subgraph Main
    T[tables/audio-note*]
    Src[audio-source<br/>取本地路径]
    Cache[online-audio-cache]
    Peaks[audio-peaks]
    Recorder[audio-recording]
    ASR[transcription<br/>现有]
    Dia[speaker-diarization]
  end
  Plugin[音频插件<br/>context.audio]
  View --> Strip & Col & Notes & Chat
  Rec --> Recorder
  View --> T
  Src --> Cache --> Plugin
  View --> Src --> Peaks
  Src --> ASR --> Dia
```

| 模块         | 位置                                                                        | 职责                                                                                      | 依赖               |
| ------------ | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| 音频笔记表   | 主进程 `modules/tables/audio-note.ts`、`audio-note-item.ts`                 | 条目与笔记的增删改查、转录 / 章节 / 说话人写入、删除级联                                  | 数据库             |
| 音频来源     | 主进程 `modules/audio-source.ts`                                            | 按 `meta_info` 给出可播放地址与本地文件路径；判定来源状态（文件缺失、插件未启用、未缓存） | 缓存、插件中继     |
| 在线音频缓存 | 主进程 `modules/online-audio-cache.ts`                                      | 插件音频下载到本机，按插件 ID + 引用去重，进度事件、取消、清理                            | `pluginAudioRelay` |
| 波形峰值     | 主进程 `modules/audio-peaks.ts`                                             | ffmpeg 解码为 8 kHz 单声道，算固定数量峰值，按文件指纹落盘缓存                            | ffmpeg             |
| 录音         | 渲染 `features/audio-note/recording/` + 主进程 `modules/audio-recording.ts` | 采集、分片写盘、暂停 / 继续、结束封装、崩溃恢复                                           | 麦克风权限、ffmpeg |
| 说话人分离   | 主进程 `modules/speaker-diarization.ts`                                     | 调用按需下载的 sherpa-onnx 分离程序，输出说话轮次；与转录段按时间对齐                     | 程序与模型下载     |
| 共用部件     | 渲染 `components/MediaNote/`                                                | 从视频笔记抽出：转录栏、笔记栏、对话面板、转录 hook                                       | —                  |
| 波形播放器   | `packages/shared/.../MediaPlayer/WaveformStrip.tsx`                         | 波形 + 章节 + 刻度 + 控件，复用 `Waveform` 绘制                                           | —                  |
| 页面         | 渲染 `ProjectView/AudioNoteView/`                                           | 组合上面部件，条目头、⋯ 菜单、版面与停靠                                                  | 共用部件           |

### 数据

新增两张表（只新增表，主库版本不变）：

```sql
CREATE TABLE IF NOT EXISTS audio_note_entries (   -- 每篇笔记一行
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  source_id INTEGER NOT NULL,                     -- audio_note_sources.id
  content_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audio_note_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  meta_info TEXT NOT NULL,                -- AudioMetaInfo JSON
  duration_ms INTEGER,                    -- 首次解码或录音结束时写入
  transcript TEXT DEFAULT '',
  transcript_segments TEXT DEFAULT '',    -- 段上带 speakerId（开了说话人区分时）
  transcript_word_segments TEXT DEFAULT '',
  speakers TEXT DEFAULT '',               -- {"S1":"周老师"}，只存改过的名字
  insights TEXT DEFAULT ''                -- 同视频笔记：{version, transcriptHash, chapters}
);
CREATE INDEX IF NOT EXISTS idx_audio_note_entries_source ON audio_note_entries(source_id);
```

表名不用 `audio_notes` / `audio_note_item`：这两个名字属于 2026-09 退役的旧音频笔记，登记在 `packages/db-schema/src/legacy-tables.json` 防复活；旧库里可能还留着旧结构的同名表，`CREATE TABLE IF NOT EXISTS` 会跳过建表、留下不兼容的列。实体 kind 与项目条目类型仍叫 `audio-note`，`row-id-high-water.sql` 把旧操作日志与身份里的 `audio-note` 编号计入新表序列，新编号不会与旧记录重合。

视频表里的 `description`、`summary`、`highlights` 不带过来（音频笔记没有对应界面）。

```ts
type AudioMetaInfo =
  | { type: "local"; filePath: string; title?: string } // 引用电脑上的文件，不拷贝
  | { type: "remote"; url: string; title?: string } // 走 remote-audio-cache
  | { type: "recording"; resourcePath: string; title?: string } // 资料库内的录音文件
  | OnlineAudioMetaInfo; // { type: 插件 ID, title, cover, ...ref }
```

- 实体 kind `audio-note`：`content-identities.ts` 登记、`content-identity.ts` 映射到 `audio_note_sources`、删除退役触发器、`row-id-high-water.sql` 登记。
- 项目条目类型 `EProjectItemType.AudioNote = "audio-note"`，`ref_id` 指向 `audio_notes.id`。
- 录音文件写进资料库资源目录。删除条目不直接删文件：资源盘点会扫描所有表里的字符串引用，`meta_info` 里的录音路径随条目删除自然失去引用，由现有的未引用资源清理处理，与视频相同。插件音频缓存不在资料库资源目录，需在 `resource-inventory` 里照 `references.onlineVideo` 加一条在线音频登记。
- 同一提交更新 `check-schema-parity.mjs` 常量与 `packages/ai/src/skills/internal/database-schema.md`。

### 共用部件：从视频笔记抽出

数据独立，界面不复制。把视频笔记里与媒体无关的部分抽到 `components/MediaNote/`，视频笔记先改用它（行为不变），音频笔记再接入。白板抽屉里的旧 `VideoNotePanel` 这轮不动。

| 共用部件                    | 来自                        | 需要的适配                                                                                                                 |
| --------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `TranscriptColumn`          | `MaterialColumn` 去掉播放器 | 顶部 `player` 插槽；划选工具条、回到当前、空态 / 转录中、字幕拖入保持原样；转录段按 `speakerId` 分轮（没有就不分）         |
| `MediaNotesStage`           | `NotesStage`                | `VideoController` 换成下面的 `MediaNoteAdapter`；工具按钮由宿主给出（视频：时间戳 + 截帧；音频：时间戳 + 书签 + 摘当前句） |
| `MediaNoteChatPanel`        | `VideoNoteChatPanel`        | 文案、快捷提问、会话 scope、工具 scope 由参数给出                                                                          |
| `useMediaNoteTranscription` | `useVideoNoteTranscription` | 取本地路径与保存结果改为参数；进度、取消、AI 断句流程不变                                                                  |

```ts
interface MediaNoteAdapter {
  getCurrentTime(): number;
  seekTo(sec: number): void;
  play(): void;
  pause(): void;
  stamp(): MediaRefStamp; // 写进时间戳节点的来源身份
  currentSegment(): TranscriptSegment | null; // 「摘当前句」用
}

interface MediaNoteItemsApi {
  // 视频、音频各给一份实现
  list(ownerId: number): Promise<NoteItem[]>;
  create(ownerId: number, title?: string): Promise<NoteItem>;
  rename(id: number, title: string): Promise<void>;
  remove(id: number): Promise<void>;
}
```

### 正文里的时间点

继续用现有的 `video-timestamp` 节点，只把来源身份放宽，不新建节点类型：

- `source.kind` 从 `"video-note"` 扩为 `"video-note" | "audio-note"`；`isVideoSourceRef` 改为 `isMediaSourceRef`，`CONTENT_ENTITY_OPTIONAL_SLOTS` 同步。
- 书签是同一节点加 `variant: "bookmark"`，单独成行、不带文字；刻度里显示为三角。
- `noteMarkers.ts` 的扫描规则不变，多一种 `bookmark`。
- `locator.ts` 的键已含 kind，音频页面播放器注册为 `kind: "page"`；右栏预览按来源 kind 渲染视频画面或波形条；「在音频页打开」进入音频笔记所在项目条目。
- 悬停卡片：视频显示截图，音频显示音频名、来源与该时刻前后一小段波形。

理由：节点类型名写在用户的文档里，新建 `audio-timestamp` 要在复制、Markdown、定位、刻度扫描各处成对维护；改名为 `media-timestamp` 则要迁移存量文档。类型名用户看不到，放宽来源是改动最小的做法。

### 波形条

`WaveformStrip`（`@tau/shared`）复用 `Waveform` 的绘制，新增章节断口、笔记刻度、播放头与控件行。峰值不在渲染进程解码（现有 `useAudioPeaks` 只支持 30 分钟、只存内存），改由主进程计算：

```ts
// 主进程 audio-peaks
async function getPeaks(localPath: string): Promise<Peaks | null> {
  const key = fingerprint(localPath); // 路径 + 大小 + 修改时间
  const hit = await readCache(key);
  if (hit) return hit;
  const ffmpeg = await FfmpegService.ensure(); // 没装就按需下载；失败返回 null
  if (!ffmpeg) return null;
  const peaks = await streamPcm(ffmpeg, localPath, { rate: 8000, mono: true }).pipe(
    bucketMax(2000)
  ); // 固定 2000 个桶，渲染时按宽度降采样
  await writeCache(key, peaks);
  return peaks;
}
```

- 渲染层拿到 `null` 时显示普通进度条，不画假波形。
- 跳过静音：从同一份峰值里找低于阈值且长于 1.5 秒的区间，播放到区间起点时直接跳到终点。
- 插件音频在缓存完成前没有本地文件：先用普通进度条在线播放，缓存完成后换成波形。

### 添加与来源

```mermaid
flowchart TD
  A[项目树 + › 添加音频] --> B{来源}
  B -->|本地音频| L[选文件] --> C[create-audio-note<br/>meta: local]
  B -->|远程音频| R[填地址] --> C2[create-audio-note<br/>meta: remote]
  B -->|插件名，如小宇宙| P[OnlineAudioSelectModal<br/>只用该插件解析] --> C3[create-audio-note<br/>meta: 插件 ID + ref]
  B -->|录一段| REC[新建空条目<br/>进入录音中] --> C4[结束后 meta: recording]
  C & C2 & C3 & C4 --> I[建 project_item + 第一篇空笔记] --> O[打开 AudioNoteView]
  C3 --> BG[后台 ensureOnlineAudio 缓存到本机]
```

- 菜单按已启用的音频插件生成，与视频的「添加视频」同一套做法；插件来源复用工作区里已有的 `OnlineAudioSelectModal` 与 `useOnlineAudioResolver`。
- `online-audio-cache` 照 `online-video-cache` 的结构：缓存身份 = sha256(插件 ID + 规范化 JSON 的 ref)，下载去重、可取消、进度节流、索引原子写。主进程调 `pluginAudioRelay.call({ kind: "playback" })` 取临时直链后单流下载。插件接口不加字段：SDK 已要求 ref 可长期保存、不放会过期的直链，ref 本身就是稳定身份。
- 来源状态（`audio-source:status`）与视频同义：`local-missing`（可重新选择文件）、`plugin-missing`（去插件中心启用）、`not-cached`（下载并播放 / 在线播放）、`deleted`。

```ts
// 主进程 audio-source
async function ensureLocalPath(meta: AudioMetaInfo, onProgress): Promise<string> {
  switch (meta.type) {
    case "local":
      return existsOrThrow(meta.filePath, "local-missing");
    case "recording":
      return existsOrThrow(libraryPath(meta.resourcePath), "local-missing");
    case "remote":
      return remoteAudioCache.ensure(meta.url, onProgress);
    default:
      return onlineAudioCache.ensure(meta.type, onlineAudioRef(meta), onProgress);
    // 插件未启用时抛 plugin-missing
  }
}
```

### 转录流水线

```mermaid
flowchart TD
  S[开始转录 / 录音结束自动触发] --> P[ensureLocalPath]
  P -->|失败| E1[提示原因，可重试]
  P --> T[transcribeAudio 现有本地引擎]
  T -->|失败或取消| E2[保留旧转录，提示]
  T --> SV[保存 segments / words]
  SV --> D{说话人区分开启？}
  D -->|否| CH
  D -->|是| DM{模型已下载？}
  DM -->|否| DL[下载说话人模型，失败则跳过并提示]
  DM -->|是| RUN[diarize 得到说话轮次]
  DL --> RUN
  RUN -->|失败| W[提示「未能区分说话人」，保留不分人的结果]
  RUN --> AS[assignSpeakers 按重叠归句，写回 segments]
  AS --> CH
  W --> CH
  CH{配了「视频总结」模型？} -->|是| G[生成章节，写 insights]
  CH -->|否| END[完成]
  G --> END
```

- 转录、AI 断句、导入字幕、章节都走抽出后的 `useMediaNoteTranscription` 与 `useVideoNoteChapters`（后者改名为 `useMediaNoteChapters`，只依赖转录段与保存函数）。
- 章节、AI 断句沿用现有的「视频总结」「转录断句优化」模型分配，不新增 AI 功能项。
- 导入字幕的格式与视频相同（`.srt/.vtt/.ass/.ssa/.lrc`）；导入的字幕不跑说话人分离，除非用户在 ⋯ 里手动「区分说话人」。

### 说话人区分

- 引擎：[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 离线说话人分离（[模型](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)：pyannote segmentation-3.0 切分 + 3D-Speaker 声纹 + 聚类），用其预编译命令行程序，由主进程以子进程调用，CPU 运行，不依赖 Python；程序与模型都按需下载。
- 分离程序与两个模型合成一个运行包，按平台（darwin-arm64 / darwin-x64 / win32-x64）发布在 `dl.taunote.app/runtimes/speaker-diarization/`，客户端按随版本提交的固定清单 `services/speaker-diarization/bundle-<平台>.json` 下载并校验 SHA-256，做法同 Qwen 运行时。在「语音转录」设置里显示为「说话人模型」，可删除。发布步骤见下文「运行包发布」。
- 开关：「设置 › AI 服务 › 语音 › 语音转录 › 区分说话人」默认关；单条在「⋯ › 本次转录设置」可临时开关并填人数（默认自动）。
- 与转录引擎解耦：分离只读 16 kHz wav（转录前 ffmpeg 已转出，复用同一份临时文件），输出说话轮次。

```ts
type Turn = { startMs: number; endMs: number; speaker: string }; // "S1"、"S2"…

/** 每段归给与之时间重叠最长的说话人；没有任何重叠时沿用上一段的说话人 */
function assignSpeakers(segments: Segment[], turns: Turn[]): Segment[] {
  let last: string | undefined;
  return segments.map(seg => {
    const best = maxBy(turns, t => overlap(seg, t));
    const speakerId = best && overlap(seg, best) > 0 ? best.speaker : last;
    last = speakerId;
    return { ...seg, speakerId };
  });
}
```

- 说话人编号按首次出现顺序重排为 S1、S2…，名字默认「说话人 N」；改名写 `speakers`。
- 手动修正：在转录段上「改归说话人…」（写该段 `speakerId`）、在名字行「合并到…」（批量改写）。重新分离会覆盖手动修正，执行前确认。
- 摘到笔记的引用块末尾带说话人名（开了区分时）。

### 录音

```mermaid
stateDiagram-v2
  [*] --> 请求权限
  请求权限 --> 录音中: 已授权
  请求权限 --> [*]: 拒绝（提示去系统设置打开麦克风）
  录音中 --> 已暂停: 暂停
  已暂停 --> 录音中: 继续
  录音中 --> 封装中: 结束录音
  已暂停 --> 封装中: 结束录音
  封装中 --> 已完成: 写 meta_info / duration_ms，排队转录
  封装中 --> 已完成: 封装失败时保留原始文件，可播放不可拖动
  录音中 --> 中断: 应用退出 / 崩溃
  中断 --> 待恢复: 下次启动发现未完成的分片
  待恢复 --> 封装中: 用户选「恢复录音」
  待恢复 --> [*]: 用户选「丢弃」
```

- 采集在渲染进程：`getUserMedia` + `MediaRecorder`（`audio/webm;codecs=opus`，约 48 kbps，一小时约 22 MB）；Chromium 的 MediaRecorder 不出 AAC，设计稿里写的 AAC 改为 Opus。
- 每 1 秒一个分片经 IPC 追加到主进程的 `<资料库>/recordings/<id>.webm.part`，旁边写 `<id>.json`（音频笔记 id、开始时间、已录时长、设备）。崩溃时最多丢 1 秒。
- 结束时主进程用 ffmpeg `-c copy` 重新封装，补上时长与索引（MediaRecorder 输出的 WebM 没有时长，不能拖动），移入资源目录，写 `meta_info = { type: "recording", resourcePath }`。ffmpeg 不可用时保留原文件并提示。
- 录音会话是应用级单例 `recordingSession`，不挂在页面组件上：切到别的页面、条目不中断，标题栏显示录音指示（点击回到该音频笔记）。同时只能有一个录音；关闭窗口或退出时确认。
- 权限：macOS 开始前调 `systemPreferences.askForMediaAccess("microphone")`，被拒时提示去「系统设置 › 隐私与安全性 › 麦克风」；Windows 由 `getUserMedia` 报错判断。输入设备由 `enumerateDevices` 列出，记住上次选择。
- 录音中笔记的时间戳取录音已录时长；结束后与音频时间轴一致，无需换算（暂停期间不计时）。

### 对话与检索

- 会话 scope `audio-note-chat`，`domainRef = String(audioNoteId)`；工具 scope `audio-note-${id}`。
- 工具：`get_audio_note_transcript_range`（按时间读转录，带说话人）与 `search_audio_note_knowledge`（检索转录与笔记）。检索直接复用视频笔记的索引库与队列，按所属类型区分；能不改索引库表就不改，必须加列时按「索引库变更」走。
- 提示词同视频：只给转录长度，要求从原句取证、引用时间；开了说话人区分时要求注明是谁说的。
- 需要登记 scope 的地方：`types/chat-session.ts`、`ChatContainer` 的 `PLUGIN_CHAT_SCOPES`、`packages/plugins/src/data.ts`、`aiTaskTargets.ts`、`model-usage/trackers.ts`、`llm-format.ts` / `LLMSection.tsx`、`entity-search.ts`、`context-lineage.ts`、MCP `scopedToolCatalog.ts` / `ServerVisual.tsx`。

### 其他接入点

新实体类型要逐处登记（照视频笔记的做法，删除级联与保留规则对齐）：

- **主进程**：`database.ts` 注册表；`tables/project.ts` 删除项目条目级联；`plugin-data.ts` / `plugin-data-readonly.ts`；`content-retention.ts`、`content-sessions.ts`（正文保留与会话扫描）；`entity-context/` 的 lineage、query、write-events；`embedding-index-orchestrator.ts`；`resource-inventory.ts`（录音文件与插件音频缓存）。
- **渲染**：`EProjectItemType`、添加菜单 `menuItems.ts` 与 `ProjectList` / `ProjectItem` 的处理、条目图标（`ProjectItem`、`ProjectMindMapView`）、更多菜单、`EditProjectView` 路由、`project-detail.page.tsx` 增加 `audioNoteItemId` 参数、批量导出树、`App.tsx` 删除事件清理、`features/context` 的标签与打开、三语词典。
- **设置**：语音转录里的「区分说话人」与说话人模型；「缓存」里列出插件音频缓存。
- **移动端**：只认出条目类型（图标、标签、上下文 lineage），打开时提示「在桌面上打开」；`src-tauri` 的 `entity_context.rs`、`content_contracts.rs`、`plugin_projects.rs`、`collaboration.rs` 按 kind 补分支，避免未知类型报错。
- **白板**：音频元素右键「打开音频笔记」放到最后一批；白板抽屉现在用的是旧 `VideoNotePanel`，音频版直接用共用部件拼，不复制旧面板。
- **官网文档**：新增 `apps/website/content/docs/audio-notes.md` 并在 `manifest.ts` 登记；在「项目」「插件」篇补入口说明。

### 失败与边界

| 场景                         | 行为                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| 本地文件被移走               | 条目照常打开，画面位置提示「找不到音频文件」+「重新选择文件…」；笔记、转录不受影响                     |
| 插件未启用 / 被卸载          | 提示去插件中心启用；已缓存的音频照常播放和转录                                                         |
| 插件音频缓存失败             | 可在线播放；转录、波形按钮提示需要先缓存，可重试                                                       |
| ffmpeg 下载失败              | 波形退成进度条；转录失败提示；录音结束保留原文件                                                       |
| 转录中删除条目               | 取消任务；删除条目、笔记、对话与索引，音频文件不直接删（与视频相同，录音文件失去引用后由资源清理处理） |
| 说话人分离失败或模型下载失败 | 不影响转录结果，提示一次                                                                               |
| 录音时磁盘写满 / 设备断开    | 自动暂停并提示，已录部分保留，可换设备继续                                                             |

## 运行包发布

说话人分离运行包由 [发布脚本](/scripts/publish-diarization-runtime.mjs) 生成并上传，在 macOS 或 Linux 上运行（要保留可执行权限）：

1. 升级上游时，核对 sherpa-onnx 发布页各平台 `shared` 包（Windows 用 `shared-MT-Release`）与两个模型的大小和 SHA-256，更新脚本里的固定记录。
2. `pnpm publish:diarization-runtime --dry-run` 只打包不上传：下载并校验上游文件，按平台组装 `bin/`、`lib/`、`models/`、`licenses/`、`NOTICE.txt`、`runtime.json`；与本机同平台的包会用四人中文录音冒烟，至少分出两个说话人才通过。
3. 使用 R2 凭据（`R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`）运行 `pnpm publish:diarization-runtime`，可加 `--platform <平台>` 只发一个。对象路径含压缩包 SHA-256；脚本从公开地址回下载校验后写入客户端固定清单。上游与布局都没变时直接跳过。
4. 随客户端提交固定清单；旧客户端继续下载自己固定的版本。

## 分批

每批可独立提交与验收，前一批不依赖后一批。

- [x] **1 共用部件抽取**：`components/MediaNote/` 下的 `TranscriptColumn`、`MediaNotesStage`、`noteMarkers` 与通用词典；视频笔记的 `MaterialColumn` / `NotesStage` 改为薄包装（播放器、笔记条目、时间戳与截帧工具），行为不变。对话面板与转录 hook 留到第 3 批随音频接入时再抽。
- [x] **2a 数据与主进程**：两张表、实体 kind、主进程表与 IPC、渲染端命令、项目条目类型 `AudioNote`、删除项目条目级联、正文保留闭包与标题同步、写入事件、导出树类型名。
- [x] **2b 条目与页面**：「添加音频 › 本地音频」入口、`AudioNoteView`、`WaveformStrip`（主进程 ffmpeg 峰值缓存、章节断口、刻度、±15 秒、跳过静音、倍速）、多篇笔记、时间戳 / 书签 ⌘⇧B / 摘当前句 ⌘⇧U、树图标与更多菜单、路由。时间点来源已放宽到 `audio-note`，在音频页内就地跳转；右栏预览与悬停卡的来源状态仍只认视频（第 7 批）。远程音频入口与插件来源一起放第 4 批。
- [x] **3 转录、章节与对话**：转录流程抽成 `useMediaNoteTranscription`（视频笔记改为包装，补平台字幕与取文件），章节 hook 接受任意记录与写库命令，对话面板按 `media` 切换会话 scope（`audio-note-chat`）、提示词与文案；检索复用视频笔记的索引库与队列（按 kind 分两组索引文件与 IPC），嵌入切换时两组一起重建。音频页接上转录、字幕导入、AI 断句、章节与 ⌘J 对话。插件对话场景（`PLUGIN_CHAT_SCOPES`）暂不开放音频笔记。
- [x] **4 在线来源**：主进程 `online-audio-cache`（身份 = 插件 ID + 规范化引用，单流下载、去重、可取消，索引与文件都在资料库下的 `online-audio-cache/`，索引只存文件名）；「添加音频」加「远程音频」与每个音频插件一行；音频页插件来源已缓存播本地文件、否则在线播放并后台缓存，转录前等缓存完成；插件未启用时提示；设置 › 缓存加「在线音频」。编辑器里的插件音频改为已缓存时播本地文件，在线播放时不再把临时直链交给远程缓存。
- [x] **5 录音**：「添加音频 › 录一段」新建录音笔记并在打开时开录；应用级录音会话（MediaRecorder 每秒一段 Opus/WebM，主进程追加到资料库 `recordings/`，旁写 JSON），暂停不计时、录音中时间戳取已录时长、设备断开或写盘失败自动暂停；结束时 ffmpeg 原样重新封装后移入 `resources/`（失败保留原文件）并自动转录；中断的录音在页面上可恢复或丢弃；macOS 开录前请求麦克风权限。标题栏录音指示与输入设备选择未做。
- [x] **6 说话人区分**：设置 › 语音转录新增「说话人」组：「转录音频后区分说话人」开关（打开时没下载就自动下载）与说话人模型行（下载 / 删除）；「本次转录设置」在音频笔记里多出「区分说话人」与人数（自动 / 2–6 人）。转录流程在保存前调用 `refineSegments`（普通与 AI 断句两条路都走），模型未下载时提示并照常保存。音频页 ⋯ › 区分说话人可对已有转录单独跑；主进程子进程调用 sherpa-onnx，`assignSpeakers` 按时间重叠归句、编号按出现顺序排为 S1、S2。转录栏换人处出名字行，点名字可改名或合并到另一位；划选一句可「改归说话人」（含新增一位）；摘录引用块与「摘当前句」末尾带「—— 说话人名」。
- [x] **7 引用与外围**：时间戳节点来源放宽到 `audio-note`，`video-source:status` 对音频笔记返回状态（`media: "audio"`），悬停卡显示音频名与来源、「在音频页打开」，点击进入音频笔记并定位（右栏预览只用于视频）；「也出现在」列出共用正文的音频笔记；白板音频元素右键「打开音频笔记」，按来源找或建音频笔记，在右侧抽屉里用窄版排布；移动端认出音频笔记条目类型（不能新建、打开提示去桌面）；官网新增「音频笔记」篇。未做：移动端 Rust 端脉络解析、时间戳来源关系登记（`CONTENT_ENTITY_OPTIONAL_SLOTS` 仍只认视频，只影响引用计数）、从白板新建的音频笔记不在项目里，删除白板元素不会删掉它。

## 验证

- 每批：`pnpm --filter desktop exec tsc --noEmit`、相关现有测试；第 1 批额外对照视频笔记的交互（划选摘录、时间戳跳转、多篇笔记、对话停靠）保持不变。
- 第 2 批：`pnpm db:schema:build`、`pnpm db:schema:check`、`pnpm db:schema:prepare`，以及 `database-schema.test.ts` 对账。
- 新增测试只落在白名单内：
  - `assignSpeakers` 的边界（无重叠、跨轮次、首段无说话人）——纯函数真边界；
  - 录音恢复：存在 `.part` + `.json` 时启动给出待恢复、恢复后写入条目——状态转换；
  - 插件音频缓存身份：同一 ref 不同键顺序得到同一缓存——契约。
- 视觉验收由用户完成。

## 进度

- [x] 设计稿：版面 A / B 对照，定稿 B。
- [x] 方案：本文档。
- [x] 说话人分离运行包发布脚本，三平台已发布到 dl.taunote.app，客户端固定清单已生成；darwin-arm64 冒烟通过，Windows 待实机验证。

## 顺带发现

- 编辑器里的插件音频曾把 `getPlayback` 给的临时直链交给 `remote-audio-cache` 自动缓存（缓存键随直链过期而变化）；第 4 批已改为在线播放时不缓存直链、已有插件音频缓存时直接播本地文件。

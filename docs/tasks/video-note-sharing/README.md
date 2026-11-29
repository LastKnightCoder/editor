# 视频笔记作为卡片、文章、项目文档使用

状态：实现完成，待用户视觉验收
目标：把某一篇视频笔记添加为卡片、文章或项目文档，多个入口共用同一个 contentId；正文里的时间戳与截图在任何文档里都能认出来源、预览和定位，来源不可用时按真实原因降级与恢复。
原型：`apps/desktop/mockups/video-note-sharing/`（`index.html` 总览，`app.html` 可交互场景）。

## 需求边界

- 单位是「一篇视频笔记」（`video_note_item`），不是整个视频；字幕、章节、视频本身不进正文。
- 正文只有一份。卡片、文章、项目文档、视频侧都是同一 contentId 的持有者，任一处修改即是修改全部。
- 普通编辑器和只读预览都能渲染视频引用；只有视频页（项目视频笔记页、白板视频笔记面板）具备插入、截帧和控制当前播放器的能力。
- 打开文档、悬停时间戳不下载、不解析视频；显示截图不依赖视频。
- 本轮不做「选中一段摘为卡片」（独立正文身份），不做「把失联引用重新关联到别的视频」。

## 已复核的现状

| 事实                                                                                                                                                     | 位置                                                                          | 对设计的影响                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 笔记条目经 `video_note_item.content_id` 持有正文；删除条目走 `ContentTable.deleteContent`，按 `ref_count` 释放，归零才物理删除                           | `tables/video-note-item.ts`、`tables/content.ts`                              | 删一处入口天然不会删掉其他入口的正文，持有语义可直接复用                       |
| 删视频条目 → `deleteVideoNote` → `removeByVideoNoteId` 逐篇释放                                                                                          | `tables/project.ts` `cleanupDeletedItem`、`tables/video-note.ts`              | 删视频只释放视频侧那一份持有，已被文章等持有的笔记保留                         |
| 卡片、文章从已有正文建入口会复用已有实体；项目经 `createSharedProjectItemFromContent`（`InsertNoteToTreeModal` 的 `shared-content` 模式）挂载            | `commands/card.ts`、`commands/article.ts`、`components/InsertNoteToTreeModal` | 三个入口全部复用，Notebook 笔记「转为卡片 / 文章 / 插入项目」是同款先例        |
| 文章与项目文档标题经 `projectContentTitle` 按 contentId 互相投影；`video_note_item.title` 独立存储，不参与                                               | `collaboration/content-sessions.ts`                                           | 标题统一需要把 `video_note_item` 加进投影（见决策 1）                          |
| 脉络「也出现在」由 `EntitySearchTable.locateAll`（卡片 / 文章 / 项目条目 / 日记 / 插件）与 `notebookProjectionsOf`（Notebook 笔记）组成                  | `entity-context/context-query.ts`、`context-lineage.ts`                       | 新增「视频笔记」一类投影即可让共用关系可见，不另造关系面板                     |
| `video-timestamp` 存 `time`、`previewUrl?`；`video-screenshot` 存 `url`、`time`、`caption`；两者只在视频页注册，点击调用注入的 `VideoController.seekTo`  | `VideoNotePanel/extensions/*`                                                 | 普通文档里目前会落成未知节点占位；需要拆出「渲染 + 定位」与「插入 + 截帧」两层 |
| 视频实体有稳定身份 `{ sourceId, kind: "video-note", entityId }`，正文节点的实体引用可登记到 `content_entity_relations`（目前只对白板页、数据表计引用数） | `db-schema/content-identities.ts`、`tables/content-entity-relations.ts`       | 视频引用直接用这套身份，登记关系但不计持有                                     |
| 取源三类：本地 `filePath`、远程 `url`（`useRemoteVideo` 查缓存、未缓存即下载）、在线插件（`useOnlineVideo`，插件缺失报 `VideoProviderMissing`）          | `useVideoNoteSource.tsx`、`services/video-source-error.ts`                    | 失败原因可以分清；预览不能直接复用「未缓存就下载」的默认行为                   |
| 右栏 `assistStack`：`pushAssist` 盖住当前视图，栏头「返回」回到下层，非 stackable 的同类视图只换参数；空间不足先收侧栏再覆盖                             | `app/AssistDock.tsx`、`app/assistStack.ts`                                    | 视频预览是一个新的辅助视图，不新增侧栏或窗口机制                               |
| 普通图片：编辑态单击选中、双击看大图；只读态单击看大图                                                                                                   | `@tau/editor` media `Image`                                                   | 截图向普通图片看齐（见决策 2）                                                 |

## 设计主张

### 1. 添加入口：在这篇笔记的 ⋯ 里，原入口不动

- 位置：项目视频笔记页 `NotesStage` 笔记栏头的 ⋯（作用于当前选中的笔记胶囊）；白板视频笔记面板的笔记标题行新增同一个 ⋯（顺带收掉列表行悬停出现的删除按钮）。
- 菜单分组「在别处使用」，组头一行说明「与这篇笔记共用正文，任一处修改都会同步」。这一行常驻菜单里，就是首次说明，不弹确认框、不记「是否首次」。
- 组内：`添加为卡片`、`添加为文章`、`添加到项目…`。已经有卡片或文章时，该行直接显示实体名和「打开」，不再出现「添加为」；已挂到的项目逐行列出（项目 / 目录），「添加到项目…」始终保留，可以再挂到别的项目。
- 添加卡片、文章：留在视频页，播放不停；底部轻提示「已添加为文章《…》」+「打开」。打开 = 页面栈推入文章详情（视频页由 Activity 保活，返回后位置不变）。不在右栏打开：同一篇正文左右各一份没有意义。
- 笔记没有标题时，「添加为文章 / 添加到项目」先在菜单旁展开一个标题输入（预填视频名 + 「笔记」），确认后创建；卡片没有标题，直接创建。
- 添加到项目：复用 `InsertNoteToTreeModal` 的 `shared-content` 模式选项目与目录，标题沿用笔记标题，挂载后提示同上。

### 2. 共用关系：沿用脉络，不加横幅

- 文章 / 卡片 / 项目文档的元信息行沿用 `ContextBadge`「N 处关联」；浮层「也出现在」新增「视频笔记」行：视频名 · 笔记名，点击进入视频页并选中这篇笔记。
- 视频侧不在笔记胶囊上挂标记，关系在 ⋯ 菜单里看（上面已列出的卡片、文章、项目）。
- 同步范围：正文、时间戳、引文、截图与说明随 contentId 同步；视频名、字幕、播放进度、项目位置各属其实体，不进正文、不随正文变化。
- 标题：推荐统一（决策 1）。笔记标题加入 `projectContentTitle` / `findContentTitle` 的投影组，视频侧改名走正文标题入口，与文章、项目文档互相同步；卡片无标题列，不受影响。

### 3. 视频引用节点：带上来源身份

```ts
type VideoSourceRef = ContentEntityReference & { kind: "video-note" }; // 稳定身份，不含路径、不含项目位置
interface VideoTimestampElement {
  type: "video-timestamp";
  time: number;
  previewUrl?: string;
  source?: VideoSourceRef;
  origin?: VideoOrigin;
}
interface VideoScreenshotElement {
  type: "video-screenshot";
  url: string;
  time: number;
  caption: string;
  source?: VideoSourceRef;
  origin?: VideoOrigin;
}
interface VideoOrigin {
  title: string;
  url?: string;
} // 插入时的快照：来源删除后仍能显示名字、访问原链接；本地文件不存路径
```

- 两个节点的定义移入 `editor-extensions/element-definitions.ts`，补上 `dataVersion: 1`（原先无版本，正文契约目录跳过它们；本机所有库与备份中都还没有这两类节点，无需迁移）。
- `source` 登记进 `content_entity_relations`（slot `videoSource`），只用于「哪些文档引用了这个视频」的统计与删除提示，不计持有。缺 `source` 的节点不登记、不报错（现有 `entityRef` 校验是必填，需要为这类可选引用开口）。
- 旧节点（无 `source`）：渲染时若正文恰好只被一个 `video_note_item` 持有，就按它所属的视频推断来源；复制出这段内容时把推断结果写进剪贴板节点，粘到别处仍指向原视频。推断不到（正文没有视频侧持有者，或有多个）显示「未关联来源」，只显示时间，不猜。不做数据迁移。
- 新插入的时间戳、截图、转录摘录一律写入 `source` 与 `origin`。

### 4. 普通文档里的呈现

- 时间戳：保持行内胶囊 `▶ 07:42`。一篇文档只引用一个视频时只显示时间；引用两个及以上视频时，胶囊前加一个按来源 ID 从主题色板派生的小圆点，悬停卡与右栏预览用同一颜色，色盲用户靠悬停卡里的视频名区分（aria-label 也带视频名）。
- 悬停 300ms 或键盘聚焦（光标选中该节点）时浮出不透明悬停卡：已有截图（无图不取帧）、视频名、来源类型、时间；只有低成本可知的异常（来源已删除、本地文件不存在、插件未启用、未关联）才写一行状态。卡内动作：「预览」（↵）、「在视频页打开」。悬停不触发网络请求。
- 截图：正文图片照常显示，图下一行来源 `▶ 07:42 · 视频名`，再下是可编辑说明。默认说明改为空（旧数据里形如「视频截图 - 07:42」的默认说明只在显示时省略，不改写数据）。图片按普通图片交互（编辑态单击选中、双击大图；只读单击大图），大图底部带「在视频中查看 07:42」；定位走来源行。
- 卡片墙、列表、只读缩略：时间戳渲染为静态文字胶囊，截图为普通缩略图，不挂播放器、不查来源状态。

### 5. 定位与预览：同源就地定位，否则右栏预览

- 宿主登记当前可用的播放器（视频页、白板视频笔记面板、右栏预览自己），按来源身份查找。有同源播放器：直接 `seekTo`，保持原播放 / 暂停状态。没有：在右栏打开「视频」辅助视图，定位到该时刻，默认暂停，播放键获得焦点（空格即播）。
- 右栏视频视图（非 stackable：再点另一个时间戳只换参数，不加历史）：
  - 栏头：视频名 + 一行小字「本地文件 / 网络视频 / B 站 · 来自《当前文档》」；按钮「在视频页打开」「放大」「关闭」。盖在对话之上时，左侧是现有的「返回 对话」。
  - 画面 16:9，纸色底栏在画面下方：播放、时间、倍速、音量、全屏；进度条下方的小点是当前文档里引用这个视频的位置。
  - 「本文中的这段视频」：按文档顺序列出这些引用（时间 + 所在段首句），当前项高亮；点一行 = 播放器定位 + 正文滚到该引用，回到原位不靠记忆。
- 焦点：鼠标点击胶囊时光标留在正文，可边看边写；键盘 ↵ 打开时焦点进入预览播放键。关闭（× 或覆盖态 Esc）后焦点回到打开它的胶囊所在位置。
- 放大、窄窗收侧栏与覆盖、Esc 退场全部沿用 `assistLayout`。
- 「在视频页打开」：视频在项目里 → 推入项目视频笔记页、选中来源笔记（若有）、定位时间；只在白板里 → 打开白板并展开该视频笔记面板；来源已删除时隐藏。

### 6. 不可用状态与恢复

状态只在右栏预览的画面位置展示（纸色面板替换画面，底栏隐藏，不画能用的控件）；正文里最多是胶囊变淡 + 悬停卡一行说明。一个视频的多处失效引用不逐个提示。

| 状态                 | 判定                                                 | 画面文案                                                                  | 动作                                                                    | 恢复范围                                              |
| -------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------- |
| 加载中               | 插件解析、远程流式缓冲                               | 正在载入 B 站视频…（沿用 `OnlineVideoLoader` / `RemoteVideoLoader` 进度） | 无                                                                      | —                                                     |
| 本地文件找不到       | 来源为本地且路径不存在（打开预览时 `fs` 检查）       | 找不到视频文件「lecture-03.mp4」 · 截图和笔记不受影响                     | 重新选择文件…                                                           | 改写这个视频的 `meta_info.filePath`，所有引用一起恢复 |
| 需要下载             | 远程地址、按设置需要本地缓存且缓存不存在（含被清理） | 视频缓存已清理 · 约 320 MB                                                | 下载并播放；可在线播放时另给「在线播放」                                | 缓存属于来源，所有引用一起恢复                        |
| 离线                 | `navigator.onLine === false`                         | 当前离线，在线视频暂时无法播放                                            | 重试                                                                    | —                                                     |
| 请求失败             | 网络请求报错 / 超时                                  | 加载失败：连接超时（原因来自取源错误）                                    | 重试                                                                    | —                                                     |
| 插件未启用           | `VideoProviderMissing`                               | 需要启用「B 站」插件才能播放                                              | 前往插件中心                                                            | 启用后自动重新取源                                    |
| 插件不可用           | 插件取源报错（如登录失效）                           | 「B 站」插件无法解析这个视频：插件返回的原因                              | 重试 · 前往插件设置                                                     | —                                                     |
| 来源已删除           | 身份解析不到                                         | 来源视频已删除 · 文字、时间和截图保留                                     | 访问原链接（有 `origin.url` 时）                                        | 不可恢复                                              |
| 未关联来源           | 旧节点推断不到                                       | 这个时间戳没有记录来源视频                                                | 无                                                                      | —                                                     |
| 截图缺失             | 图片资源读取失败                                     | 图片位置显示 16:9 纸色占位「截图文件缺失 · 07:42」                        | 来源可播放且支持截帧时「重新截取」                                      | 只替换这一张的 `url`                                  |
| 操作中 / 失败 / 成功 | 重试、下载、重选文件                                 | 按钮变「重试中…」；失败更新原因；成功换回画面                             | 成功提示「已重新关联视频文件 · 3 篇文档的引用已恢复」（数字来自关系表） | —                                                     |

### 7. 删除不同对象

| 操作                                           | 正文与截图                                   | 其他入口                     | 视频侧         | 文档里的视频引用                         | 确认框补充一句                                                                  |
| ---------------------------------------------- | -------------------------------------------- | ---------------------------- | -------------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| 视频侧删除这篇笔记，且有其他入口               | 保留                                         | 不变                         | 笔记胶囊消失   | 仍指向该视频，可定位                     | 「这篇笔记也是文章《…》，移除后文章保留正文」；按钮「从视频中移除」             |
| 视频侧删除这篇笔记，无其他入口                 | 删除（现状）                                 | —                            | 胶囊消失       | 别的文档复制过去的引用仍可定位           | 现有文案                                                                        |
| 删除卡片 / 文章 / 从项目移除文档，视频侧仍持有 | 保留                                         | 其余不变                     | 不变           | 不变                                     | 「视频笔记仍保留这篇正文」                                                      |
| 删除来源视频（项目条目或白板）                 | 只被视频持有的笔记删除；被其他入口持有的保留 | 保留，脉络里的视频笔记行消失 | —              | 显示「来源已删除」，保留文字、时间、截图 | 「2 篇笔记也在别处使用，会保留；另有 5 篇文档引用此视频，引用会保留文字与截图」 |
| 本地文件丢失、缓存被清理、插件停用             | 不变                                         | 不变                         | 播放时提示恢复 | 预览时提示恢复                           | 非删除操作，无确认框                                                            |

截图资源跟随正文持有：实现时须确认资源回收只在正文最后一次持有释放后发生。

## 模块与接线

| 模块                                 | 职责                                                                                                             | 依赖                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `editor-extensions/video-ref/`（新） | 时间戳、截图的渲染、悬停卡、复制时写入推断来源；定义 `IVideoLocator` 服务；加入 `getContentKit` 与只读 kit       | element-definitions、`useVideoSourceStatus`                                |
| `VideoNotePanel/extensions/*`        | 只保留视频页能力：插入命令、快捷键、截帧、转录摘录；插入时写 `source` / `origin`                                 | `VideoController`                                                          |
| `features/video-note-share/`         | 分享菜单、右栏 `video.assist.tsx`、预览取源与不可用状态、删除影响提示                                            | `assistStack`、`video-ref/locator.ts`、`useVideoNoteSource`                |
| `useVideoSourceStatus`（新，渲染端） | 合并主进程批量状态与插件登记，按来源去重缓存；列表与只读预览不调用                                               | IPC `video-source:status`、`useVideoProviders`                             |
| 主进程 `tables/video-source.ts`      | `video-source:status`（身份、本地文件、标题与所在位置，不联网）、`video-source:relink-local`、引用与删除影响统计 | `ContentIdentityTable`、关系表                                             |
| 视频笔记菜单                         | `NotesStage` 与 `VideoNotePanel` 共用「在别处使用」菜单组件                                                      | `buildCardFromContent`、`buildArticleFromContent`、`InsertNoteToTreeModal` |
| 脉络                                 | `videoNoteProjectionsOf`，LineageNode 增加 `video-note-item` 展示与打开                                          | `entity-context`                                                           |
| 标题投影                             | `projectContentTitle` / `findContentTitle` 纳入 `video_note_item`；`updateVideoNoteItem` 改名走正文标题入口      | `content-sessions.ts`                                                      |
| 删除提示                             | 删除笔记 / 删除视频前查询其他持有者与引用数                                                                      | `EntitySearchTable.locateAll`、关系表                                      |

## 流程与伪代码

### 添加为文章（卡片同理，无标题步骤；项目多一步选目录）

```
⋯ 菜单 ─ 已有文章？ ─是→ 「打开文章《…》」→ 推入文章页
          │否
          └→ 「添加为文章」─ 笔记无标题？─是→ 菜单内标题输入（预填）→ 确认
                                 │否
                                 └→ buildArticleFromContent(contentId, title)
                                    → 视频页不动 + 轻提示「已添加为文章《…》 打开」
```

```ts
async function addAsArticle(item: VideoNoteItem, title?: string) {
  const existing = await findArticleByContentId(item.contentId); // 复用，不重复建
  if (existing) return openArticle(existing.id);
  const finalTitle = item.title || title; // 菜单内先要标题
  await setContentTitle(item.contentId, finalTitle); // 投影到 video_note_item / articles / project_item
  const article = await buildArticleFromContent({ contentId: item.contentId, title: finalTitle });
  toast(t("videoNote.share.addedArticle", { title: finalTitle }), {
    action: () => openArticle(article.id),
  });
}
```

### 点击时间戳

```
点击 / ↵ ─→ locator.find(source) 有同源播放器？
              ├是→ player.seekTo(time)（保持播放状态）
              └否→ source 缺失？─是→ 悬停卡已说明「未关联来源」，点击无动作
                     │否
                     └→ showAssist("video", { source, time, fromDoc, fromNodeId })
                          → 右栏：status = video-source:status(source)（不联网）
                             ├可播 → 取源（不自动下载）→ 暂停在 time
                             └不可用 → 画面位置显示原因 + 恢复动作
关闭 ─→ hideAssist / backAssist → 焦点回到 fromNodeId
```

```ts
interface IVideoLocator {
  register(source: VideoSourceRef, controller: VideoController): Disposable; // 视频页、白板面板、右栏预览
  locate(source: VideoSourceRef | undefined, time: number, from: { docId: string; nodeId: string }): void;
}

function locate(source, time, from) {
  if (!source) return;
  const player = registry.get(sourceKey(source));
  if (player) return player.seekTo(time, { keepPlaying: true });
  showAssist(VIDEO_DOCK_ID, { source, time, from }); // 非 stackable：再点只换参数
}

// 右栏视图
function VideoDockView({ source, time, from }) {
  const status = useVideoSourceStatus(source); // 主进程：身份、本地文件、缓存、插件，不联网
  if (status.kind !== "playable") return <VideoUnavailable status={status} />;
  const { src } = useVideoNoteSource(status.metaInfo, { autoDownload: false });
  useEffect(() => controller.seekTo(time, { autoplay: false }), [time]);
  useEffect(() => locator.register(source, controller), [source]);
  return <><Player src={src} marks={refsInDoc(from.docId, source)} /><RefsInThisDoc /></>;
}
```

### 恢复来源

```ts
async function relinkLocal(source: VideoSourceRef) {
  const file = await pickVideoFile();
  await ipc.invoke("video-source:relink-local", { source, filePath: file }); // 改 video_notes.meta_info
  statusCache.invalidate(source); // 所有引用这个来源的节点、预览一起刷新
  const count = await ipc.invoke("video-source:reference-count", { source });
  toast(t("videoRef.relinked", { count }));
}
```

### 删除

```ts
async function confirmRemoveNote(item: VideoNoteItem) {
  const holders = await locateAll(item.contentId); // 卡片 / 文章 / 项目文档
  const others = holders.filter(h => h.kind !== "video-note-item");
  await confirm(others.length ? t("removeNote.shared", { names: others }) : t("removeNote.only"));
  await removeVideoNoteItem(item.id); // 释放一份持有；others 仍持有正文与截图
}
```

## 决策（用户已确认，按推荐实现）

1. 标题是否统一：推荐统一（笔记标题加入正文标题投影）。不统一的代价是同一篇正文在视频页和文章列表里叫两个名字，且文章改名后视频页看不出来。
2. 截图点击：推荐向普通图片看齐（单击选中、双击大图，定位走图下来源时间）；原来「单击图片即跳播」与普通图片行为冲突，也让选中、拖动、删除变难。
3. 预览位置：推荐「同源就地定位，否则右栏预览」，右栏留「在视频页打开」。直接跳视频页会离开正在写的文档，查一处引用的成本太高。

## 进度

- [x] 现状调研
- [x] 设计稿与原型
- [x] 用户确认决策 1–3
- [x] 节点契约（video-timestamp / video-screenshot dataVersion 1，可选 source 登记 videoSource 关系，不计持有）与正文 kit 渲染
- [x] 标题投影纳入 video_note_item；脉络「也出现在」列出视频笔记
- [x] 两个视频页的「在别处使用」菜单与删除提示
- [x] 定位服务、右栏视频视图、主进程 video-source 状态 / 重新关联 / 引用统计
- [x] 官网使用文档、架构分篇
- [x] 移动端脉络同口径列出视频笔记行（手机暂无视频页，点按不跳转）
- [ ] 用户视觉验收

## 验证

自动回归覆盖 SQLite 持有与交错删除、标题事务回滚与空标题、CRDT 白板关系、Slate 复制来源与 Enter、媒体 DOM 定位、还焦、跨窗口和白板导航、离线缓存、插件启用与失败重试、本地重新关联，以及过期和乱序响应。桌面相关 17 个文件 109 个用例、白板相关 22 个用例、协作引用 3 个用例、共享取源 2 个用例通过。

压力场景包括 1,000 份正文分享与交错释放、1,000 次来源切换及逆序响应、1,000 次标题广播逆序返回、10,000 段落与 1,000 处引用、5,000 次播放器和引用挂载释放，以及 1,000 条白板视频引用进入删除历史。核对最后持有释放、引用去重、未经选择不下载、最新结果生效和登记释放，不以时钟阈值作为单测断言。

复跑压力用例时设置 `TAU_VIDEO_NOTE_STRESS=1`；白板旧连接回归另设 `TAU_DATABASE_RECONNECT_STRESS=1`。桌面入口是 `features/video-note-share/__tests__/`、`editor-extensions/video-ref/__tests__/`、主进程 `tables/__tests__/video-source.test.ts`；协作包入口是 `src/whiteboard-relations.test.ts`。压力用例默认不执行，不使用真实资料库。

桌面与白板类型检查、格式检查、架构边界、文档链接检查，以及隔离目录中的渲染构建和隐藏窗口启动检查通过。启动检查覆盖主窗口、内容转换入口与插件窗口。截图和浏览器视觉走查未执行；真实平台媒体解码和第三方服务仍由实机验收确认。

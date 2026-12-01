# 在线视频批量添加（B 站合集 / 分 P）

目标：粘贴一个 B 站合集、多 P 视频或合集页链接，勾选其中多个视频一次添加，每个视频照旧是一条独立的视频引用。

设计稿：[/apps/desktop/mockups/online-video-batch/index.html](/apps/desktop/mockups/online-video-batch/index.html)

## 现状

- 插件 SDK（`packages/plugins/src/video.ts`）的 `VideoInstance.resolve(url)` 只返回一个视频：标题、封面、清晰度变体，变体里的 `ref` 被宿主保存。
- B 站插件（`plugins/tau-plugin-bilibili`）的 `getVideoInfo` 调 `/x/web-interface/view`，响应里已经带 `pages`（分 P）和 `ugc_season`（合集），目前只取 `?p=` 指定的那一 P。合集页链接（`space.bilibili.com/<mid>/lists/<sid>`）`matches` 返回 true，但 `resolve` 会报「无法从链接中找到 Bilibili 视频」。
- 宿主所有入口共用 `useOnlineVideoResolver` + `OnlineVideoSelectModal`：粘贴 → match → resolve → 选清晰度 → `onConfirm(selection)`，一次一个。入口有四处：编辑器插入、白板、项目树（建视频笔记）、学习空间添加资料。

## 结论

能做。SDK 只在 `ResolvedVideo` 上加一个可选字段 `list`，不加新方法：用户只粘贴一个链接，宿主只调一次 `resolve`，链接指向什么由插件一次回答清楚。旧插件不返回 `list` 照常工作；旧宿主忽略 `list`。

## SDK 接口

```ts
export interface VideoListItem {
  title: string;
  cover?: string;
  /** 秒，用于列表展示 */
  duration?: number;
  /** 交给 resolve 的地址，宿主逐个解析后保存 ref */
  url: string;
}

export interface VideoList {
  /** 合集名或视频标题（分 P 时） */
  title: string;
  /** 列表种类的界面叫法，如「合集」「分 P」，由插件给出 */
  label: string;
  items: readonly VideoListItem[];
  /** 链接正好是其中一项时给出下标；不给表示链接指向列表本身，界面直接进入勾选 */
  current?: number;
}

export interface ResolvedVideo {
  // title / cover / variants / defaultVariant 不变
  /** 链接所属或指向的视频列表 */
  list?: VideoList;
}
```

识别规则（插件负责）：

| 粘贴的链接                     | `resolve` 返回                          | 界面                                   |
| ------------------------------ | --------------------------------------- | -------------------------------------- |
| 普通单个视频                   | 该视频，无 `list`                       | 现状                                   |
| 合集里的一集 / 多 P 视频的一 P | 该视频 + `list`（带 `current`）         | 单个确认 + 一行「属于合集 · 选择多个」 |
| 合集页 / 系列页                | 第一项作为视频 + `list`（无 `current`） | 直接进入勾选                           |

设计取舍：

- 列表项只给 `url`，不直接给 `ref`。清晰度判断只在 `resolve` 里有一份，批量添加按顺序逐个调 `resolve` 取 `defaultVariant`（顺序执行避免平台限流，也保证写入顺序）。
- 一个链接只返回一个列表：视频在合集里返回合集，否则多 P 时返回分 P。合集里的多 P 视频按分 P 展开（标题「视频名 - 分 P 名」，与单个解析命名一致）。
- 批量不选清晰度，每个视频用插件给的默认档。单个添加保持清晰度下拉。
- 旧宿主遇到合集页链接会直接添加第一集（现在是解析失败），可接受。

宿主校验沿用 `validateResolved`：`list` 不是对象、`items` 为空或某项缺 `url`/`title` 时整个 `list` 丢弃（单个视频照常可用），`current` 越界视为未给。

## B 站插件

`resolve(url)` 在现有逻辑上补 `list`：

1. 合集页链接（`/lists/<sid>?type=season`、`channel/collectiondetail?sid=`）→ `/x/polymer/web-space/seasons_archives_list` 分页取全；系列（`type=series`、`channel/seriesdetail?sid=`）→ `/x/series/archives`。再用第一项走单个视频解析。
2. 视频页 / 短链 → view 接口：有 `ugc_season` 用合集，`pages.length > 1` 用分 P，否则无 `list`。
3. 列表上限 500 项，超出截断；界面的「共 N 个」显示实际返回数。

收藏夹、稍后再看本期不做。

## 宿主流程

```mermaid
flowchart TD
  A[粘贴链接 · 解析] --> B{match}
  B -- 否 --> E[现有错误提示]
  B -- 是 --> C[resolve]
  C -- 失败 --> E
  C --> D{list? 入口支持批量?}
  D -- 无 list 或入口不支持 --> S[单个视频确认 · 现状]
  D -- 有 current --> H[单个视频确认 + 「属于合集 · 选择多个」]
  D -- 无 current --> L[列表勾选]
  H -- 选择多个 --> L
  L -- 添加 N 个 --> P[逐个 resolve → onAddOne，行内显示进度]
  P --> R{有失败?}
  R -- 否 --> Z[关闭弹窗 · toast 已添加 N 个]
  R -- 是 --> F[失败行留在弹窗，可重试失败项或关闭]
```

伪代码：

```ts
// 批量确认（useOnlineVideoBatch）
for (const item of selected) {
  row(item).status = "resolving";
  const info = await call({ kind: "resolve", pluginId, url: item.url });
  const ref = info.variants[info.defaultVariant ?? 0].ref;
  await onAddOne({ url: item.url, providerId, title: info.title, cover: info.cover, ref });
  row(item).status = "done"; // 失败 → "failed"，保留错误文案
}
```

失败行为：每个视频独立写入，成功的不回滚；失败项可「重试失败的 N 个」。停止后不再开始新的项，已添加的保留。进行中弹窗锁定。

不支持批量的入口（白板）：不传 `onAddOne`，不显示「属于合集」；合集页链接（无 `current`）提示「请粘贴单个视频的链接」。

## 决定

- 入口：项目树、编辑器插入、Notebook（学习空间）支持批量；白板只支持单个。
- 项目树：先建一个以合集命名的空文档，视频笔记按列表顺序挂在它下面；在子项目里添加时文档挂在当前项下。
- 编辑器：按顺序连续插入 N 个视频块。
- Notebook：按列表顺序逐个创建视频资料并入队下载转录，必要时重排以保持集数顺序。
- 批量用默认清晰度；不做「已添加」去重。

## 进度

- [x] 调研与方案、设计稿确认
- [x] SDK + 宿主（`packages/plugins/src/video.ts`、`video-registry.ts` 校验、`OnlineVideoSelectModal` 勾选与进度、项目树与编辑器入口）
- [x] B 站插件（`resolve` 附带合集 / 分 P / 合集页 / 系列页列表）
- [x] 文档同步（架构 plugins.md、模板 providers/video.md、官网 video-notes.md）
- [ ] 真实账号验收：本机请求 B 站接口返回 412，合集页与系列接口只对照了 yt-dlp 的实现，未连真实接口
- [ ] 发布：SDK 新版本（含 `VideoList`），之后 B 站插件改用 SDK 类型、升版本与 CHANGELOG
- [ ] 收尾：方案现状已在 architecture；验收后删本目录并更新 docs/README

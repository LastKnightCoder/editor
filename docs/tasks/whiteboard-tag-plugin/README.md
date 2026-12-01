# 白板标签插件

状态：进行中

目标：在白板上插入一张写字的标签，可以稍微倾斜，像随手贴上去的。设计稿见 [mockup.html](mockup.html)。

## 需求

- 白板「扩展工具」里有「标签」，点一下画布放一张，进入文字输入。
- 三种形状：胶囊（圆角条）、吊牌（带孔的挂签）、胶带（两端撕口的纸胶带）。
- 配色取主题的 `--tau-tag-1..5`（实色描边 + soft 底），外加一档「墨」（中性）；换主题自动跟随，不提供自定义色板。
- 倾斜 -12°～12°，用宿主通用的倾斜项（见下文 SDK 一节）：5 档预设与「随手一点」（在 ±3°～6° 里随机一个）。
- 宽度随文字长度自动伸缩，角点缩放整体放大缩小（字号跟着变）。
- 原则：插件不做独有交互。文字输入、倾斜、缩放、画风都用 SDK 的通用能力，插件只画标签外观。
- 支持页面手绘画风（`sketch: true`），描边走 `useSketch`。
- 记住上次用的形状与配色（`IPluginStorage`），和火柴人一样。

不做：任意角度旋转手柄、箭头连接、富文本、多行长文本（长文本请用便签/文本卡片）、标签之间的分类管理。

## 现状（调研结论）

| 能力            | 宿主现状                                                                                                                                          | 对标签的影响                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 几何 `rotation` | `WhiteboardGeometry`、协作模型和作者 `updateElement` 都已支持这个字段并持久化，但渲染、选框、缩放手柄、命中都按轴对齐矩形处理，内置元素也没有用它 | 补宿主通用倾斜后直接用它存角度                            |
| 富文本/字段文本 | 宿主有 `FieldText`（基于 `getTextBinding` 的协作增量输入），只给内置元素用；作者只能拿到 `api.getTextBinding()` 返回的原始 `EditorTextField`      | 插件要就地编辑文字，要么自己接 textarea，要么失焦整段写回 |
| 属性面板控件    | `AttrPopover`、`OptionGrid`、`Seg`、`SketchPopover` 已公开                                                                                        | 够用                                                      |
| 简略预览        | `schematic` 的 `path` 支持归一化路径                                                                                                              | 倾斜的标签画成四边形 path 即可                            |

## 方案

### 倾斜交给宿主

插件声明 `interaction.tilt`，角度存在元素几何的 `rotation`（单位：度，绕元素中心）。插件按未倾斜的框绘制，不读角度。宿主负责其余部分，见下文 SDK 一节。

### 数据模型

```ts
type TagData = {
  text: string; // 协作文本字段
  shape: "pill" | "hang" | "tape";
  tint: "ink" | 1 | 2 | 3 | 4 | 5;
};
// 倾斜角在 geometry.rotation，不在 data
// defineElement<TagData>({ dataVersion: 1, collaboration: { textFields: ["text"] }, ... })
```

### 模块（插件仓库 `plugins/tau-plugin-tag`，结构照抄火柴人）

| 文件                           | 职责                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| `src/index.tsx`                | `defineWhiteboardExtension`：元素声明、工具、属性栏               |
| `src/element.tsx`              | `render`（形状 + 文字；双击进入 `ElementTextField`）、`schematic` |
| `src/model/measure.ts`         | 纯函数：文字宽度 → 标签宽度                                       |
| `src/model/shapes.ts`          | 三种形状的轮廓路径（给手绘描边和 schematic 共用）                 |
| `src/commands.ts`              | `setStyle`、按文字重算宽度                                        |
| `src/components/Inspector.tsx` | 形状 / 配色两个 `AttrPopover`（画风与倾斜由宿主追加）             |
| `src/preferences.ts`           | 记住形状与配色                                                    |

### 主流程

```mermaid
flowchart TD
  A[扩展工具 · 标签] --> B[点击画布]
  B --> C[build: 读偏好 → 随手倾斜角写入 rotation → 按默认文字算外框]
  C --> D[元素插入并选中, 进入文字编辑]
  D --> E{编辑结束}
  E -- 文字为空 --> F[删除这张标签]
  E -- 有文字 --> G[按文字宽度重算外框]
  G --> H[选中状态: 属性栏 形状/配色/倾斜/画风]
  H -- 改倾斜 --> I[宿主倾斜项: 改 rotation, 一次撤销]
  H -- 双击 --> D
```

失败行为：只读画布不出编辑态与属性栏（宿主已拦）；偏好读取失败用默认样式并在工具面板提示，可重试；`schema` 校验不过的数据提交被宿主拒绝，不落库。

## SDK 是否需要补充

**倾斜：补宿主通用能力 `interaction.tilt`。** 任何插件元素声明后都能小角度倾斜，交互一致：

```ts
defineElement({
  interaction: { resize: { handles: "corners" }, tilt: { max: 12 } }, // max：1～30 度
  // build 里可写初始角度：{ ...rect, rotation: 4 }
});
```

| 部分       | 宿主行为                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| 渲染       | 作者 `render` 与选框、角点放进同一个绕中心的旋转组，插件按未倾斜的框画                                                |
| 缩放       | 拖角点时把指针换算到元素自身方向再缩放，并平移补偿，让对角在画布上不动；倾斜时不做吸附                                |
| 点击与框选 | 默认命中按倾斜后的矩形算；外接范围（框选、视口裁剪、组选框）取倾斜后的包围盒。作者自己声明的 `isHit`/`getBounds` 优先 |
| 属性栏     | 单选时在插件属性项后追加「倾斜」：按 `max` 生成 5 档预设和「随手一点」，改动经属性栏写 `rotation`，一次撤销           |
| 连接       | 与 `connect` 同时声明时，箭头端点、吸附与自定义连接点都落在倾斜后的边上；正交线首末段垂直于倾斜的边                   |
| 限制       | 简略预览不画倾斜                                                                                                      |

不声明 `tilt` 的元素保持现状，`rotation` 被忽略；内置元素不受影响。

**就地编辑文字：已补 `ElementTextField`。** 原先插件只能拿到 `api.getTextBinding()` 的原始句柄，要自己复刻输入法、增量写入、撤销重做与失败提示。现在 `@tau/plugins/whiteboard` 公开：

```ts
ElementTextField(props: {
  elementId: string; field: string;   // 本插件元素 + 已声明的 textFields 字段
  multiline?: boolean;                // 默认单行，Enter 结束
  autoFocus?: boolean;
  placeholder?; className?; style?; "aria-label"?;
  onDone?(): void;                    // 失焦 / 单行 Enter / Escape
})
```

结构：作者入口 `packages/whiteboard/src/extensions/ElementTextField.tsx`（props 与服务标识 `IElementTextField` 在同目录 `elementTextFieldService.ts`），从插件作用域服务取实现，不加载编辑器代码（白板边界检查要求作者契约不引入 `@tau/editor`）。实现 `components/ElementFieldInput.tsx` 复用 `bindTextFieldTextarea`，经作者 API 的 `getTextBinding` 取句柄（归属与 `textFields` 校验沿用），聚焦期间登记 `isEditingElements`，失焦切分历史。桌面端在 `apps/desktop/src/app/plugins/whiteboard-services.ts` 为每个插件作用域注册实现。

双击进入编辑不需要再补接口：插件元素的 React 渲染能直接收到 `onDoubleClick`，命中元素时画布不会再新建文本。

## 决策

- 插件不做独有交互，倾斜与文字输入都做成 SDK 通用能力。
- 标签先用纯文本；要富文本时新增可选字段（不升版本），并另补 SDK 富文本组件。
- 标签不声明箭头连接；SDK 层面倾斜与连接可以同时声明。
- 新建默认「随手」倾斜 3°～6°；三种形状都做。
- 新建时文字预填「标签」并全选，直接输入即替换；结束编辑时文字为空才删除这张标签。
- 外框宽度只在本机结束编辑时按实测文字收紧（绕中心），渲染时不自动改几何，避免各端字体差异互相改写。

## 进度

- [x] 调研白板插件契约与火柴人实现
- [x] 方案与设计稿评审
- [x] SDK：`interaction.tilt`（类型检查、边界检查、几何单测通过；未在真实客户端里拖拽验证）
- [x] SDK：`ElementTextField`（类型检查、白板边界检查通过；未在真实客户端里试输入）
- [x] 插件实现：独立仓库 LastKnightCoder/tau-plugin-tag，已作为 `plugins/tau-plugin-tag` submodule
- [ ] 在 Tau 里安装验证：新建即输入、双击编辑、清空删除、宽度收紧、属性栏、手绘、倾斜缩放
- [x] SDK 0.70.0 已发布（npm integrity 与本地包一致），插件锁文件来自 npm
- [ ] 插件中心首次网页提交以绑定仓库

## 验证

- SDK 0.70.0 候选包（`--docs-ref=e1439a4`，模板分支 `codex/sdk-0-70-whiteboard-docs`）仓库外作者验证通过；发布后插件用 npm 依赖冻结安装、构建通过，仓库 CI 通过。

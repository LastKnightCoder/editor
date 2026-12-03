# Tau Markdown 写入侧块级语法糖（tau-md）

状态：待开始（方案已确认，暂未编码）

目标：在 Tau Markdown v1 中增加只进不出的 `tau-md` 块级展开围栏，让 Agent 在容器内部（如 `columns`、`callout`、`detail`、`tabs`、`blockquote`）或全文混编新增大片内容时可直接写普通 Markdown，同时不破坏原有节点的 `collabId`、契约与严格往返保证。

## 需求

- **痛点**：现有 `tau-scoped-plan.ts` 仅在顶层块间 `insert` 时接受普通 Markdown；当 Agent 在已有容器块内追加新子块或做新旧混编时，必须手写多层 `:::tau` AST（如 `bulleted-list` → `list-item` → `paragraph` → `tau-inline`），Token 开销大且易因节点类型名或 `:::` 闭合错误被解码器打回。
- **范围**：
  - 允许 Agent 在顶层或任意 `:::tau {...}` 容器的 `children` 中使用动态反引号围栏 ` ```tau-md ` 写入标准 Markdown，解码时展开为标准 Slate 块数组。
  - `encodeTauMarkdown` 保持原样，永远不输出 `tau-md`，不修改 `<!-- tau-markdown:1 -->` 协议版本头。
  - 仅在 Agent 编辑写入入口显式开启，不影响本地 `.md` 文件读取、导入器、同步与备份链路。
- **非目标**：
  - 不修改 Yjs 协作协议与 `NodeTree`。
  - 不改变 `canReconcileScopedBlocks` 语义。
  - 不允许 `tau-md` 声明 `collabId` 或 `tauContract`。

## 方案

### 涉及模块与接口

1. **`@tau/markdown`（[format.ts](/packages/markdown/src/tau/format.ts)、[decode.ts](/packages/markdown/src/tau/decode.ts)）**
   - `TauMarkdownOptions` 新增可选字段 `allowBlockMarkdown?: boolean`（默认 `false`）。
   - `encode.ts` 与 `isTauMarkdown` 保持不变。
   - `decode.ts` 的 `readNode(path, depth)` 在 `options.allowBlockMarkdown` 为真时识别 `/^\u0060{3,}tau-md(?: |$)/` 围栏：
     - 复用 `frame()` 解析动态反引号围栏（正文含 ` ``` ` 代码块时外层使用更长反引号，无闭合歧义）。
     - 拒绝属性头（`Object.keys(value.attributes).length > 0`）、拒绝空内容、拒绝缺少 `options.processor`。
     - 拒绝内部嵌套 Tau 协议语法（`isTauMarkdown(value.text)` 为真时直接 `fail`），防止借 `tau-md` 夹带协议头或 `tau-meta` 绕过契约校验。
     - 调用 `options.processor.importFromMarkdown(value.text)` 展开为块节点数组。
     - 递归校验展开结果：计入当前整篇文档的 `limits.maxNodes` 与 `limits.maxDepth` 预算，且拒绝展开节点携带 `collabId` 或 `tauContract`。
   - 更新 `TAU_MARKDOWN_HELP`，补充一行说明：新增大段普通块可在顶层或容器内用 `tau-md` 围栏写普通 Markdown，修改已有块仍保留原 `:::tau` 与 `collabId`。

2. **`@tau/plugins/content`（[contract-markdown.ts](/packages/plugins/src/contract-markdown.ts)）**
   - `importDocument` 增加可选参数透传 `{ allowBlockMarkdown?: boolean }`（默认 `false`）。
   - 同容器内保留的旧 `:::tau` 块继续按原契约字典校验；`tau-md` 展开出的新块不含 `tauContract`，交由后续 `prepareContentContracts().createDocument` 补齐当前契约并分配新 `collabId`。

3. **桌面端 Agent 写入编译（[tau-scoped-plan.ts](/apps/desktop/src/services/content-editing/tau-scoped-plan.ts)、[prepare-edit.ts](/apps/desktop/src/services/content-editing/prepare-edit.ts)）**
   - `decodeTauEditSource` 与 `importDocument` 在 Agent 编辑提交阶段传 `allowBlockMarkdown: true`。
   - 已有顶层块局部修改（`!group.insertion`）与全文替换（`wholeDocument`）仍保留既有 `isTauMarkdown(after)` 与 `IMMUTABLE_METADATA` 校验，不允许整块降级为裸普通 Markdown。
   - `previewScopedPlan` 会将编译结果重编回标准 `:::tau` 快照并生成审阅 diff，其余链路复用现有实现。

### 主流程与关键分支

````mermaid
flowchart TD
  A["Agent 提交编辑"] --> B{"wholeDocument 或 !insertion?"}
  B -- "是" --> C{"isTauMarkdown(after)?"}
  C -- "否" --> E1["拒绝：FORMAT_REQUIRED"]
  C -- "是" --> D["decodeTauMarkdown(..., allowBlockMarkdown: true)"]
  B -- "否（顶层块间 insert）" --> F["既有普通/原生导入分支"]

  D --> G{"命中 ```tau-md 围栏?"}
  G -- "否" --> H["既有 :::tau / tau-inline / tau-text 解码"]
  G -- "是" --> I{"校验：无属性头 / 非空 / 无嵌套 Tau / 有 processor?"}
  I -- "失败" --> E2["拒绝：INVALID_NATIVE_MARKDOWN"]
  I -- "通过" --> J["processor.importFromMarkdown(raw)"]
  J --> K{"预算与安全校验：maxNodes/maxDepth 且无 collabId/tauContract?"}
  K -- "失败" --> E2
  K -- "通过" --> L["展开并入当前父节点 children"]

  H --> M["contract-markdown.importDocument"]
  L --> M
  M --> N["canReconcileScopedBlocks / createDocument"]
  N --> O["previewScopedPlan 重编回标准 :::tau 并输出审阅 diff"]
````

核心解码伪代码（`decode.ts` 的 `readNode`）：

```ts
if (options.allowBlockMarkdown && /^\u0060{3,}tau-md(?: |$)/.test(line)) {
  const value = frame();
  if (Object.keys(value.attributes).length) return fail("tau-md 不接受属性头");
  if (!options.processor) return fail("当前处理器不支持块级 Markdown 展开");
  if (!value.text.trim()) return fail("tau-md 内容不能为空");
  if (isTauMarkdown(value.text)) return fail("tau-md 内不能嵌套 Tau Markdown 语法");

  const blocks = options.processor.importFromMarkdown(value.text);
  validateExpandedBlocks(blocks, depth, limits, () => ++count);
  return blocks;
}
```

### 使用示例

````markdown
:::tau {"type":"column","collabId":"col-2"}
:::tau {"type":"paragraph","collabId":"p-old"}
```tau-inline
保留的原有段落（原 collabId 不动）
```
:::

```tau-md
### 补充方案

- 要点一：**直接写普通 Markdown**
- 要点二：外层用 4 个反引号，内层代码块与 `:::tip` 均无闭合冲突

:::tip{title="注意"}
列内嵌套提示块直接解析为标准节点
:::
```

:::
````

## 决策

- **开启范围**：`allowBlockMarkdown` 默认 `false`，仅在 Agent 编辑写入入口（`tau-scoped-plan.ts` / `prepare-edit.ts`）显式开启，保持普通文档导入、原生 `.md` 文件读取与备份链路 100% 严格不变。
- **防降级策略**：采用轻约束——修改已有顶层块时仍要求外层保留 `:::tau`（由 `isTauMarkdown` 把关），容器内部的新旧混编由审阅（Suggestion）diff 呈现给用户验收，不额外引入复杂的黑名单拦截。

## 进度

- [ ] `@tau/markdown`：`TauMarkdownOptions.allowBlockMarkdown`、`decode.ts` 的 `tau-md` 展开与预算/安全校验、`TAU_MARKDOWN_HELP` 补充说明
- [ ] `@tau/plugins/content`：`contract-markdown.ts` 的 `importDocument` 透传 `allowBlockMarkdown`
- [ ] `apps/desktop`：`tau-scoped-plan.ts` 与 `prepare-edit.ts` 接入 `allowBlockMarkdown: true`
- [ ] 针对性测试：补充 `tau-markdown` 解码/边界拒绝用例（嵌套 Tau 拦截、预算超限、伪造 `collabId`/`tauContract` 拒绝、动态反引号含代码块与 directive）及容器内新旧混编审阅编译用例
- [ ] 文档收尾：完成后将协议事实沉淀至 [packages/markdown/README.md](/packages/markdown/README.md) 与 [docs/architecture/content-storage.md](/docs/architecture/content-storage.md)，退役本任务文档并更新 [docs/README.md](/docs/README.md)

## 验证

待实现后执行：

- `pnpm --filter @tau/markdown test`
- `pnpm --filter @tau/plugins test src/__tests__/contract-markdown.test.ts`
- `pnpm --filter desktop exec vitest run src/mcp/providers/__tests__/content-edit-recovery.test.ts src/services/content-editing`
- `pnpm --filter @tau/markdown check && pnpm --filter @tau/plugins check && pnpm --filter desktop exec tsc --noEmit`

# 查询数据库

用于编写、修改与修复查询数据库的 DSL / JavaScript，以及正文中的 tau-query / tau-queryjs 查询块。普通静态 Markdown 表格、普通代码展示和一般文字润色按原任务处理。

查询面板与实时查询块的编辑、执行入口在电脑提供。手机可使用本技能准备代码；不能把手机中的普通代码块当作已创建并运行的查询块。

## 确定目标与上下文

- 根据用户当前需求区分正文里的查询块与独立数据库。修改查询定义不会修改源卡片、文章、项目文档、待办或日程。
- 用户指“当前文档”“这个查询”时，有 get_current_context 工具就先定位实际 contentId、选区、光标块与前后文；contentId 不等于 cardId/articleId/projectItemId。
- 用 get_content_markdown 读取目标正文和 snapshotId；必要时用 resolve_entity_content_id 定位正文。正文中的 tau-query/tau-queryjs 围栏给出当前语言、代码，以及可选 qdb 元数据。
- 主对话不会自动同步界面上尚未保存的面板报错；需要核对真实运行结果或排错时，优先调用 `run_query_database` 在隔离沙箱中试跑并取得精确错误或预览行，不得在未试跑时声称“执行无错误”。
- 元数据中的真实项目、表、正文和字段 ID 来自当前定义、参数、用户或可用的只读工具；不编造编号。使用 sql_query 探查结构前读取 database-schema 技能。

## 编辑已有正文查询

工具可用时沿用正文的快照与审阅链路：

1. 读取目标查询的完整 Markdown 围栏。多个查询相似时利用前后文与选区消歧，不只猜第一个匹配。
2. 只改用户要求的语言、代码或参数。保持原有列 key、未要求修改的来源范围及展示配置。
3. 用 find_content_ranges 精确定位完整查询块，携带其 snapshotId 和实际返回的 matchId 提交 apply_content_edit_operations；replace 可附 expectedText 防止误替换。当前正文工具对块内源码子串未必能无损定位，遇到 UNSUPPORTED_RANGE 时重读并针对完整查询块处理，不升级为整篇覆盖。
4. 参数与展示配置存在时，围栏后的 qdb= 值是 encodeURIComponent(JSON.stringify({params,presentation}))。只改代码时保留原 qdb 值；确需改参数时解码后仅改 params，保留 presentation 并正确重编码。没有可靠编码方法时给出具体参数改法，不手猜编码，也不清空配置。
5. 沿用工具返回的定位与版本信息，不自造或擦写节点身份。SCOPE_CONFLICT/ANCHOR_CHANGED 时重读目标并基于新内容生成操作；COMMIT_PENDING 表示上次提交仍未确认，说明逐条结果并结束本轮重试，下次编辑由平台再次核对。
   同一目标重读后再次冲突时停止改写并报告未完成，不扩大为整篇覆盖，也不覆盖用户正在输入的内容。

6. 根据工具返回区分已提交、待审阅、冲突和失败。遵守既有 Agent × 正文权限；技能不会授予写入或直接应用权限。

新建正文查询时插入专用围栏：

````markdown
```tau-query
TABLE title AS "内容", source AS "来源"
FROM cards
WHERE hasTag("读书")
```
````

JavaScript 使用 tau-queryjs。普通 javascript 围栏只展示代码。不要把实时结果写成静态 Markdown 表格替代查询，也不要把整个正文改造成一个查询块。

## 独立数据库与试跑闭环

独立查询定义保存在 `data_table_queries`，计算结果只在运行期计算；`data_tables.rows` 为空不能证明查询结果为空。

1. **查看与定位**：先用 `list_data_tables`（按 `kind: "query"` 识别查询表）与 `read_data_table` 取得当前源码、参数与 `revision`。
2. **沙箱试跑验证**：编写或修改查询（无论是独立查询表还是正文 `tau-query` / `tau-queryjs` 块）后，先调用 `run_query_database` 在同款隔离沙箱中试跑。若返回解析或运行错误，依据报错修正代码并再次试跑，直至通过。
3. **受控写入**：新建独立查询表调用 `create_query_database`，修改已有独立查询表调用 `update_query_database`（传入最新 `expectedRevision` 避免覆盖用户改动；默认会在保存前自动试跑校验）。不得通过 SQL UPDATE、直接文件改库或写 `data_tables.rows` 绕过接口。
4. **未配置工具时的降级**：若当前运行环境（如手机端）未提供查询执行或写入工具，则提供完整代码与参数并明确说明尚未运行或写入。编写和修复代码时使用下方共用参考。

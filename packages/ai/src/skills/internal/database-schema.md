# database-schema：主数据库只读查询指南

使用 `sql_query` 前先阅读本 Skill。

## 规则

- 卡片、文章、项目文档的相同非零 `content_id` 共用标签；白板与指向它的白板项目条目共用标签。关联时合并已有标签，后续标签替换、删除和清空同步到同组入口；独立正文不受影响。

- 只查询当前主库；`sql_query` 只允许单条 SELECT/WITH/EXPLAIN 或受限结构 PRAGMA。
- 独立分配的整数 `id` 统一使用 `AUTOINCREMENT`，下表主键定义按类型简写；`library_identity.id` 固定为 1，`content_id` 等从属主键不独立分配。
- 优先显式列名、必要 JOIN、WHERE 和 LIMIT；默认最多返回 200 行。
- `contents` 保存正文元数据及尚未拆块的快照；完整当前正文从只读视图 `content_snapshots` 读取，字段与 `contents` 相同。正文 Markdown、编辑快照和语义检索继续调用专用工具，不要把整列内容直接返回。
- 读取数据表内容优先使用 `list_data_tables` 与 `read_data_table`（单元格已按字段模型转纯文本、公式列现算）；`sql_query` 查询 `data_tables` 只用于统计聚合，`columns`/`rows` 是 JSON 列，不要整列返回。

## 常用查询

```sql
SELECT id, title, content_id, update_time FROM cards ORDER BY update_time DESC LIMIT 20;
SELECT id, title, content_id, create_time FROM articles WHERE create_time >= :start_time LIMIT 200;
SELECT i.id, i.title, i.is_completed, g.title AS group_title FROM todo_item i LEFT JOIN todo_group g ON g.id=i.group_id WHERE i.is_archived=0 LIMIT 200;
SELECT e.id, e.title, e.start_date, c.title AS calendar_title FROM calendar_event e LEFT JOIN calendar c ON c.id=e.calendar_id WHERE e.start_date >= :start_date LIMIT 200;
```

## 表和字段

### `schema_meta`

桌面与移动共用的数据库版本及结构指纹；应用只打开当前基线。

| 字段         | SQLite 定义                 |
| ------------ | --------------------------- |
| `key`        | `TEXT PRIMARY KEY NOT NULL` |
| `value`      | `TEXT NOT NULL`             |
| `updated_at` | `INTEGER NOT NULL`          |

### `library_identity`

完整库的来源身份与身份基线；`confirmed_snapshot` 为空表示尚未确认传播快照。本机库名不能证明同源。

| 字段                 | SQLite 定义                         |
| -------------------- | ----------------------------------- |
| `id`                 | `INTEGER PRIMARY KEY CHECK(id = 1)` |
| `source_id`          | `TEXT NOT NULL UNIQUE`              |
| `baseline_id`        | `TEXT NOT NULL`                     |
| `confirmed_snapshot` | `TEXT`                              |
| `create_time`        | `INTEGER NOT NULL`                  |

### `content_document_blocks`

当前正文的顶层块，单块编辑仅更新对应行；完整正文从 `content_snapshots` 视图读取。

| 字段         | SQLite 定义                                                  |
| ------------ | ------------------------------------------------------------ |
| `content_id` | `INTEGER NOT NULL REFERENCES contents(id) ON DELETE CASCADE` |
| `block_id`   | `TEXT NOT NULL`                                              |
| `position`   | `INTEGER NOT NULL`                                           |
| `content`    | `TEXT NOT NULL`                                              |
| `count`      | `INTEGER NOT NULL`                                           |

### `content_document_node_blocks`

元素节点到顶层块的归属，支持按变更节点定位受影响正文块。

| 字段         | SQLite 定义        |
| ------------ | ------------------ |
| `content_id` | `INTEGER NOT NULL` |
| `node_id`    | `TEXT NOT NULL`    |
| `block_id`   | `TEXT NOT NULL`    |

### `content_document_block_counts`

正文块字数所用的声明规则及当前整篇结构预算，保存为 JSON；规则变化时重算一次已有块的字数。

| 字段         | SQLite 定义                                                     |
| ------------ | --------------------------------------------------------------- |
| `content_id` | `INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE` |
| `rules`      | `TEXT NOT NULL`                                                 |

### `document_history_entries`

资料库里关着正文时产生的历史版本及回放检查点索引。通过编辑历史入口读取正文历史。

| 字段           | SQLite 定义                                                                 |
| -------------- | --------------------------------------------------------------------------- |
| `document_id`  | `TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE` |
| `sequence`     | `INTEGER NOT NULL`                                                          |
| `operation_id` | `TEXT NOT NULL`                                                             |
| `revision`     | `TEXT NOT NULL`                                                             |
| `checkpoint`   | `INTEGER NOT NULL`                                                          |
| `byte_count`   | `INTEGER NOT NULL`                                                          |
| `metadata`     | `TEXT NOT NULL`                                                             |

### `document_history_payloads`

历史检查点和 Yjs 增量的二进制分片。通过正文历史入口回放。

| 字段          | SQLite 定义        |
| ------------- | ------------------ |
| `document_id` | `TEXT NOT NULL`    |
| `sequence`    | `INTEGER NOT NULL` |
| `part`        | `INTEGER NOT NULL` |
| `state`       | `BLOB NOT NULL`    |

### `content_history_versions`

随资料库同步的正文历史。版本身份稳定，回放和撤销按同一篇正文内的身份引用定位。每篇保留最近 100 条编辑记录；retired 版本仅作依赖或去重标记，不显示为恢复点。payload_codec 为 raw 或 gzip-v1，通过历史入口解码；已退役且无依赖的 payload 为空。

| 字段            | SQLite 定义                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `id`            | `TEXT NOT NULL PRIMARY KEY`                                                                                            |
| `document_id`   | `TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE`                                            |
| `sequence`      | `INTEGER NOT NULL DEFAULT -1 CHECK (sequence>=-1)`                                                                     |
| `version_key`   | `TEXT NOT NULL`                                                                                                        |
| `previous_id`   | `TEXT REFERENCES content_history_versions(id) DEFERRABLE INITIALLY DEFERRED`                                           |
| `target_id`     | `TEXT REFERENCES content_history_versions(id) DEFERRABLE INITIALLY DEFERRED`                                           |
| `checkpoint`    | `INTEGER NOT NULL CHECK (checkpoint IN (0,1))`                                                                         |
| `metadata`      | `TEXT NOT NULL`                                                                                                        |
| `payload_codec` | `TEXT NOT NULL DEFAULT 'raw' CHECK(payload_codec IN ('raw','gzip-v1') AND (payload_codec='raw' OR length(state)>=54))` |
| `state`         | `BLOB CHECK (length(state) BETWEEN 1 AND 8388608)`                                                                     |
| `retired`       | `INTEGER NOT NULL DEFAULT 0 CHECK (retired IN (0,1))`                                                                  |

### `content_history_retirements`

| 字段          | SQLite 定义                 |
| ------------- | --------------------------- |
| `version_id`  | `TEXT NOT NULL PRIMARY KEY` |
| `document_id` | `TEXT NOT NULL`             |
| `version_key` | `TEXT NOT NULL`             |

### `content_contract_definitions`

资料库内按稳定摘要共享的不可变契约定义，文档通过摘要数组关联；不要整列返回定义。

| 字段         | SQLite 定义                 |
| ------------ | --------------------------- |
| `hash`       | `TEXT PRIMARY KEY NOT NULL` |
| `definition` | `TEXT NOT NULL`             |

### `content_documents`

正文的稳定身份、存储格式与不可变契约目录，与 `contents` 同归属；存储格式 4 为整篇快照、5 为分块，契约定义从共享表装载，正文协作协议仍为 2。不要整列返回 `contract_ids`。

| 字段                     | SQLite 定义                                                     |
| ------------------------ | --------------------------------------------------------------- |
| `content_id`             | `INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE` |
| `document_id`            | `TEXT NOT NULL UNIQUE`                                          |
| `format_version`         | `INTEGER NOT NULL`                                              |
| `contract_ids`           | `TEXT NOT NULL`                                                 |
| `revision`               | `TEXT NOT NULL`                                                 |
| `state_established`      | `INTEGER NOT NULL DEFAULT 0 CHECK(state_established IN (0,1))`  |
| `migration_operation_id` | `TEXT`                                                          |
| `migration_receipt`      | `TEXT`                                                          |

### `entity_identities`

库内实体稳定身份到本地记录的映射。支持正文、卡片、文章、日记片段、项目条目、白板、白板页、数据表与视频笔记；物理删除触发器退役身份，数值主键和创建时间同时复用也不能继承原身份。

| 字段          | SQLite 定义        |
| ------------- | ------------------ |
| `entity_kind` | `TEXT NOT NULL`    |
| `entity_id`   | `TEXT NOT NULL`    |
| `local_id`    | `INTEGER NOT NULL` |
| `created_at`  | `INTEGER NOT NULL` |
| `retired_at`  | `INTEGER`          |

### `content_entity_relations`

正文节点持有外部实体的关系账，以正文、节点及槽位去重。本机协作与撤销历史的持有不存入此表。

| 字段          | SQLite 定义                                                                 |
| ------------- | --------------------------------------------------------------------------- |
| `document_id` | `TEXT NOT NULL REFERENCES content_documents(document_id) ON DELETE CASCADE` |
| `node_id`     | `TEXT NOT NULL`                                                             |
| `slot`        | `TEXT NOT NULL`                                                             |
| `source_id`   | `TEXT NOT NULL`                                                             |
| `entity_kind` | `TEXT NOT NULL`                                                             |
| `entity_id`   | `TEXT NOT NULL`                                                             |

### `task_assistant_operation`

助理业务操作的执行回执与撤销材料；不要将快照列整列返回模型。

| 字段               | SQLite 定义                                                                |
| ------------------ | -------------------------------------------------------------------------- |
| `id`               | `TEXT PRIMARY KEY NOT NULL`                                                |
| `batch_id`         | `TEXT NOT NULL`                                                            |
| `request_id`       | `TEXT NOT NULL UNIQUE`                                                     |
| `tool_name`        | `TEXT NOT NULL`                                                            |
| `request_hash`     | `TEXT NOT NULL`                                                            |
| `request_json`     | `TEXT`                                                                     |
| `conversation_key` | `TEXT`                                                                     |
| `status`           | `TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed','undone'))` |
| `phase`            | `TEXT NOT NULL`                                                            |
| `before_json`      | `TEXT`                                                                     |
| `after_json`       | `TEXT`                                                                     |
| `result_json`      | `TEXT`                                                                     |
| `error_json`       | `TEXT`                                                                     |
| `create_time`      | `INTEGER NOT NULL`                                                         |
| `update_time`      | `INTEGER NOT NULL`                                                         |
| `undo_until`       | `INTEGER NOT NULL`                                                         |

### `plugin_operations`

插件对业务数据的可恢复操作（当前为删除）。`action` 为 `delete`；`entity` 为 `card` / `article` / `todo` / `event`；`payload` 为恢复所需的 JSON（卡片、文章是删除前的行快照，待办与日程是助理操作 ID），不要整列返回；`restored_time` 非空表示已恢复。写入新记录时清除超过 7 天的记录。

| 字段            | SQLite 定义                         |
| --------------- | ----------------------------------- |
| `id`            | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `plugin_id`     | `TEXT NOT NULL`                     |
| `action`        | `TEXT NOT NULL`                     |
| `entity`        | `TEXT NOT NULL`                     |
| `entity_id`     | `TEXT NOT NULL`                     |
| `title`         | `TEXT NOT NULL DEFAULT ''`          |
| `payload`       | `TEXT NOT NULL`                     |
| `create_time`   | `INTEGER NOT NULL`                  |
| `restored_time` | `INTEGER`                           |

### `plugin_entities`

插件自建的内容（如周记），每项持有一份 `contents` 正文。`(plugin_id, kind, key)` 唯一，`kind` 与 `key` 由插件定义；`meta` 为插件附带的 JSON；`orphaned_time` 是旧版本留下的标记。卸载默认保留数据，用户可在卸载时选择清除。

| 字段            | SQLite 定义                         |
| --------------- | ----------------------------------- |
| `id`            | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `plugin_id`     | `TEXT NOT NULL`                     |
| `kind`          | `TEXT NOT NULL`                     |
| `key`           | `TEXT NOT NULL`                     |
| `title`         | `TEXT NOT NULL DEFAULT ''`          |
| `content_id`    | `INTEGER NOT NULL`                  |
| `meta`          | `TEXT NOT NULL DEFAULT '{}'`        |
| `create_time`   | `INTEGER NOT NULL`                  |
| `update_time`   | `INTEGER NOT NULL`                  |
| `orphaned_time` | `INTEGER`                           |

### `plugin_entity_kinds`

插件为自建内容声明的类型外观，用于在搜索、引用等处显示。`label` 为类型名（如「周记」），`icon` 为图标 SVG 文本（空串表示未声明）。

| 字段          | SQLite 定义                |
| ------------- | -------------------------- |
| `plugin_id`   | `TEXT NOT NULL`            |
| `kind`        | `TEXT NOT NULL`            |
| `label`       | `TEXT NOT NULL`            |
| `icon`        | `TEXT NOT NULL DEFAULT ''` |
| `update_time` | `INTEGER NOT NULL`         |

### `plugin_element_resources`

插件正文节点里哪些字段是图片、视频、音频或文件。`type` 为节点类型，`resources` 为 JSON 数组，每项含 `path`（如 `images[].url`）与 `kind`。

| 字段          | SQLite 定义        |
| ------------- | ------------------ |
| `plugin_id`   | `TEXT NOT NULL`    |
| `type`        | `TEXT NOT NULL`    |
| `resources`   | `TEXT NOT NULL`    |
| `update_time` | `INTEGER NOT NULL` |

### `plugin_kv`

插件的私有设置与数据（插件里的 `context.storage`），`value` 为 JSON 文本，内容由插件定义。

| 字段          | SQLite 定义        |
| ------------- | ------------------ |
| `plugin_id`   | `TEXT NOT NULL`    |
| `key`         | `TEXT NOT NULL`    |
| `value`       | `TEXT NOT NULL`    |
| `update_time` | `INTEGER NOT NULL` |

### `plugin_links`

插件内容（`plugin_entities`）指向其他内容的有序关联（插件里的 `context.links`，如问题管理插件关联的探究材料），会显示在目标的脉络里。`from_id` 为来源实体 ID；`to_kind` / `to_id` 为目标的插件引用类型与 ID（如 `card` / `12`、`material` / `excerpt:3`）；`to_created_at` 为建立关联时目标的创建时间，编号被新内容复用时判为已删除；`role` 为插件定义的角色，`data` 为附加 JSON。

| 字段            | SQLite 定义                  |
| --------------- | ---------------------------- |
| `id`            | `TEXT PRIMARY KEY NOT NULL`  |
| `plugin_id`     | `TEXT NOT NULL`              |
| `from_id`       | `INTEGER NOT NULL`           |
| `to_kind`       | `TEXT NOT NULL`              |
| `to_id`         | `TEXT NOT NULL`              |
| `to_created_at` | `INTEGER NOT NULL`           |
| `role`          | `TEXT NOT NULL DEFAULT ''`   |
| `sort_index`    | `INTEGER NOT NULL`           |
| `data`          | `TEXT NOT NULL DEFAULT '{}'` |
| `create_time`   | `INTEGER NOT NULL`           |

### `plugin_records`

插件内部的结构化数据（插件里的 `context.records`，如分组、操作轨迹），用户在界面上看不到。`collection` 为插件定义的集合名，`data` 为 JSON 文本；`orphaned_time` 是旧版本留下的标记。卸载默认保留数据，用户可在卸载时选择清除。

| 字段            | SQLite 定义                  |
| --------------- | ---------------------------- |
| `id`            | `TEXT PRIMARY KEY NOT NULL`  |
| `plugin_id`     | `TEXT NOT NULL`              |
| `collection`    | `TEXT NOT NULL`              |
| `data`          | `TEXT NOT NULL DEFAULT '{}'` |
| `create_time`   | `INTEGER NOT NULL`           |
| `update_time`   | `INTEGER NOT NULL`           |
| `orphaned_time` | `INTEGER`                    |

### `plugin_ref_grants`

用户在插件的选择窗口里亲手选过的内容，插件之后读取这些内容的标题不需要读取权限。`kind` 为插件引用类型（如 `card`、`material`），`ref_id` 为插件看到的引用 ID；`target_created_at` 为选择时目标的创建时间。

| 字段                | SQLite 定义        |
| ------------------- | ------------------ |
| `plugin_id`         | `TEXT NOT NULL`    |
| `kind`              | `TEXT NOT NULL`    |
| `ref_id`            | `TEXT NOT NULL`    |
| `target_created_at` | `INTEGER NOT NULL` |
| `create_time`       | `INTEGER NOT NULL` |

### `task_assistant_content_pin`

| 字段                 | SQLite 定义        |
| -------------------- | ------------------ |
| `operation_id`       | `TEXT NOT NULL`    |
| `content_id`         | `INTEGER NOT NULL` |
| `content_created_at` | `INTEGER NOT NULL` |

### `doc_task_calendar_link`

| 字段                 | SQLite 定义           |
| -------------------- | --------------------- |
| `calendar_event_id`  | `INTEGER PRIMARY KEY` |
| `content_id`         | `INTEGER NOT NULL`    |
| `content_created_at` | `INTEGER NOT NULL`    |
| `task_id`            | `TEXT NOT NULL`       |
| `series_id`          | `TEXT`                |
| `occurrence_date`    | `TEXT`                |
| `create_time`        | `INTEGER NOT NULL`    |

### `todo_recurrence_history`

| 字段               | SQLite 定义                 |
| ------------------ | --------------------------- |
| `series_id`        | `TEXT PRIMARY KEY NOT NULL` |
| `todo_item_id`     | `INTEGER NOT NULL`          |
| `todo_created_at`  | `INTEGER NOT NULL`          |
| `effective_date`   | `TEXT NOT NULL`             |
| `rule_json`        | `TEXT`                      |
| `create_time`      | `INTEGER NOT NULL`          |
| `rule_create_time` | `INTEGER`                   |
| `rule_update_time` | `INTEGER`                   |

### `todo_occurrence_override`

| 字段              | SQLite 定义        |
| ----------------- | ------------------ |
| `todo_item_id`    | `INTEGER NOT NULL` |
| `todo_created_at` | `INTEGER NOT NULL` |
| `series_id`       | `TEXT NOT NULL`    |
| `occurrence_date` | `TEXT NOT NULL`    |
| `state_json`      | `TEXT NOT NULL`    |
| `update_time`     | `INTEGER NOT NULL` |

### `todo_schedule_occurrence`

| 字段                | SQLite 定义           |
| ------------------- | --------------------- |
| `calendar_event_id` | `INTEGER PRIMARY KEY` |
| `series_id`         | `TEXT NOT NULL`       |
| `occurrence_date`   | `TEXT NOT NULL`       |

### `item_reminder`

待办与日程的提醒。`owner_type='todo'` 只存首个之外的追加提醒（首个在 `todo_item.remind_before`）；`owner_type='event'` 存日程的全部提醒。`offset_ms` 为基准时刻减提醒时刻（毫秒），全天日程以当天零点为基准。

| 字段         | SQLite 定义                                           |
| ------------ | ----------------------------------------------------- |
| `owner_type` | `TEXT NOT NULL CHECK(owner_type IN ('todo','event'))` |
| `owner_id`   | `INTEGER NOT NULL`                                    |
| `offset_ms`  | `INTEGER NOT NULL`                                    |

### `data_change_log`

业务变化身份日志，位于 52_data_changes 分片，先建日志再建保留边界。持久触发器与业务事务共同提交、回滚，覆盖独立及正文待办、日程、目录及提醒/备注投影/关联变化。只含身份，不含正文或凭据；序号由 SQLite 分配，不依赖时钟。索引 `idx_data_change_domain_seq(domain,seq)` 用于按请求域续读。

| 字段        | SQLite 定义                                             |
| ----------- | ------------------------------------------------------- |
| `seq`       | `INTEGER PRIMARY KEY AUTOINCREMENT`                     |
| `domain`    | `TEXT NOT NULL`                                         |
| `entity_id` | `TEXT NOT NULL`                                         |
| `operation` | `TEXT NOT NULL CHECK(operation IN ('upsert','delete'))` |
| `action`    | `TEXT CHECK(action IN ('created','updated','deleted'))` |

`operation` 为 upsert/delete；删除保留删除前身份。`action` 为 created/updated/deleted，用于对象通知；历史记录为空，不猜测补齐。日志有界裁剪，旧游标不能把缺失历史当作空结果。备注投影通过 `idx_calendar_event_detail_content(detail_content_id)` 定位所属日程，不扫描其他日程。

### `data_change_state`

单行 main 保存变更读取协议与已经裁剪的序号边界。清理日志与更新边界同事务；本机工作区代次和授权修订保存在主库同步范围之外，不写本表。

| 字段               | SQLite 定义                                          |
| ------------------ | ---------------------------------------------------- |
| `id`               | `TEXT PRIMARY KEY NOT NULL CHECK(id='main')`         |
| `protocol_version` | `INTEGER NOT NULL`                                   |
| `pruned_through`   | `INTEGER NOT NULL DEFAULT 0`                         |
| `retention`        | `INTEGER NOT NULL DEFAULT 100000 CHECK(retention>0)` |

### `document_task_identities`

53_document_task_changes 分片的主库轻量身份目录，不复制正文、提醒或规则。按变动正文片段更新，身份和 data_change_log 与投影同事务；页面查询索引可以独立重建。

| 字段                 | SQLite 定义                         |
| -------------------- | ----------------------------------- |
| `id`                 | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `content_id`         | `INTEGER NOT NULL`                  |
| `content_created_at` | `INTEGER NOT NULL`                  |
| `part_key`           | `TEXT NOT NULL`                     |
| `task_id`            | `TEXT NOT NULL`                     |

同一正文/创建时间/片段/任务唯一；`idx_document_task_identity_content(content_id,part_key)` 与 `idx_document_task_identity_task(content_id,content_created_at,task_id)` 支持变动片段、持有者和重复身份检查。整篇使用空 part_key，块使用 block_id。document_task_visible_identities 按有效来源及 excluded/promoted 设置筛选，不过滤完成和归档。

### `document_task_projection_state`

初始化逐批持久保存进度；目录结构丢失后切换 epoch 并重新准备，含正文旧游标失效。

| 字段               | SQLite 定义                                          |
| ------------------ | ---------------------------------------------------- |
| `id`               | `TEXT PRIMARY KEY NOT NULL CHECK(id='main')`         |
| `version`          | `INTEGER NOT NULL`                                   |
| `after_content_id` | `INTEGER NOT NULL DEFAULT 0`                         |
| `ready`            | `INTEGER NOT NULL DEFAULT 0`                         |
| `epoch`            | `TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))` |

### `document_task_projection_errors`

无法解析或身份重复时持久记录错误，保留旧任务身份，拒绝完成正文变化检查点；正文修复后捕获触发器清除对应错误。重复身份按当前正文片段的 JSON 检查，不扫描其他正文。

| 字段         | SQLite 定义        |
| ------------ | ------------------ |
| `content_id` | `INTEGER NOT NULL` |
| `part_key`   | `TEXT NOT NULL`    |
| `reason`     | `TEXT NOT NULL`    |

联合主键为 (content_id,part_key)，不保存损坏正文载荷。内部候选/片段视图只投影现有主库正文，不另存一份内容。来源匹配复用既有 content_id 索引，日记旧正文引用另由 idx_diary_entries_content_id(content_id) 支持。

### `contents`

`content` 非空时承载整篇快照，为 NULL 时当前正文由 `content_document_blocks` 持有。读取正文使用 `content_snapshots`，不要把 NULL 当作空正文。

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |
| `content`     | `TEXT`                              |
| `count`       | `INTEGER DEFAULT 0`                 |
| `ref_count`   | `INTEGER DEFAULT 0`                 |

### `content_ai_meta`

正文的 AI 元信息（卡片 / 文章 / 项目文档），主键即 `contents.id`。`meta` 为 JSON：`title`（卡片标题）、`summary`（一句话要点）、`concepts`、`claims`；`text_digest` 为生成时正文的 MinHash 指纹；`model` 为 `providerId/modelId`。

| 字段          | SQLite 定义           |
| ------------- | --------------------- |
| `content_id`  | `INTEGER PRIMARY KEY` |
| `schema_ver`  | `INTEGER NOT NULL`    |
| `text_digest` | `TEXT NOT NULL`       |
| `meta`        | `TEXT NOT NULL`       |
| `model`       | `TEXT NOT NULL`       |
| `create_time` | `INTEGER NOT NULL`    |
| `update_time` | `INTEGER NOT NULL`    |

### `content_ai_insights`

正文的 AI 洞见（用户在详情页点「AI 洞见」时生成），主键即 `contents.id`。`result` 为 JSON：`lead`（位置概述）、`marks`（可连接 / 重复 / 矛盾 / 可以展开，带原文片段、对方与处理状态）、`asks`；`text_digest` 为分析时的正文指纹。

| 字段          | SQLite 定义           |
| ------------- | --------------------- |
| `content_id`  | `INTEGER PRIMARY KEY` |
| `schema_ver`  | `INTEGER NOT NULL`    |
| `text_digest` | `TEXT NOT NULL`       |
| `result`      | `TEXT NOT NULL`       |
| `model`       | `TEXT NOT NULL`       |
| `create_time` | `INTEGER NOT NULL`    |
| `update_time` | `INTEGER NOT NULL`    |

### `content_pending_releases`

引用计数归零但暂缓删除的正文登记（`contents.id`）。开库时回收超过宽限期且引用仍为 0 的正文，撤销重新引用时删除登记。

| 字段          | SQLite 定义           |
| ------------- | --------------------- |
| `content_id`  | `INTEGER PRIMARY KEY` |
| `released_at` | `INTEGER NOT NULL`    |

### `compose_boards`

创作模式的素材板：一份正文（`contents.id`）对应一页白板画布（`white_board_contents.id`，不建 `white_boards` 行，不出现在白板列表）。`intent` 为写作意图；`dismissed` 为 JSON 字符串数组，记用户移走的 AI 召集资料（实体 key，如 `card:12`），再找时排除。

| 字段          | SQLite 定义                  |
| ------------- | ---------------------------- |
| `content_id`  | `INTEGER PRIMARY KEY`        |
| `page_id`     | `INTEGER NOT NULL`           |
| `intent`      | `TEXT NOT NULL DEFAULT ''`   |
| `dismissed`   | `TEXT NOT NULL DEFAULT '[]'` |
| `create_time` | `INTEGER NOT NULL`           |
| `update_time` | `INTEGER NOT NULL`           |

### `knowledge_ai_insights`

主题与全局层的 AI 洞见（后台按知识地图主题分层生成）与项目回顾。`scope` 取 `subtopic` / `topic` / `global` / `project`；`members` 为 JSON 成员快照 `[[contentId, 元信息指纹]]`（主题身份对应与变化量都靠它）；`overview` 为给上一层读的概述 JSON；`result` 为 JSON：`lead`、`marks`（呼应 / 问了没写 / 重复 / 矛盾 / 缺一环 / 同一思路 / 还缺 / 可能属于这里 / 还薄，带处理状态）、`asks`；`increments` 为连续增量改写的次数。

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `scope`       | `TEXT NOT NULL`                     |
| `parent_id`   | `INTEGER`                           |
| `project_id`  | `INTEGER`                           |
| `label`       | `TEXT NOT NULL`                     |
| `members`     | `TEXT NOT NULL`                     |
| `overview`    | `TEXT NOT NULL`                     |
| `result`      | `TEXT NOT NULL`                     |
| `increments`  | `INTEGER NOT NULL DEFAULT 0`        |
| `model`       | `TEXT NOT NULL`                     |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `white_board_contents`

| 字段          | SQLite 定义                                  |
| ------------- | -------------------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL` |
| `create_time` | `INTEGER NOT NULL`                           |
| `update_time` | `INTEGER NOT NULL`                           |
| `name`        | `TEXT`                                       |
| `data`        | `TEXT`                                       |
| `ref_count`   | `INTEGER DEFAULT 0`                          |
| `img_url`     | `TEXT DEFAULT ''`                            |
| `page_key`    | `TEXT`                                       |

### `white_board_content_pending_releases`

引用计数归零但暂缓删除的白板页登记（`white_board_contents.id`）。开库时回收超过宽限期且引用仍为 0 的页，页被重新引用时删除登记。

| 字段          | SQLite 定义           |
| ------------- | --------------------- |
| `content_id`  | `INTEGER PRIMARY KEY` |
| `released_at` | `INTEGER NOT NULL`    |

### `white_boards`

| 字段                            | SQLite 定义                                  |
| ------------------------------- | -------------------------------------------- |
| `id`                            | `INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL` |
| `create_time`                   | `INTEGER NOT NULL`                           |
| `update_time`                   | `INTEGER NOT NULL`                           |
| `tags`                          | `TEXT`                                       |
| `title`                         | `TEXT`                                       |
| `description`                   | `TEXT`                                       |
| `snapshot`                      | `TEXT`                                       |
| `white_board_content_ids`       | `TEXT DEFAULT '[]'`                          |
| `active_white_board_content_id` | `INTEGER DEFAULT NULL`                       |

### `cards`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |
| `tags`        | `TEXT`                              |
| `content_id`  | `INTEGER`                           |
| `is_top`      | `INTEGER DEFAULT 0`                 |

### `articles`

| 字段              | SQLite 定义                         |
| ----------------- | ----------------------------------- |
| `id`              | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `title`           | `TEXT NOT NULL`                     |
| `author`          | `TEXT`                              |
| `create_time`     | `INTEGER NOT NULL`                  |
| `update_time`     | `INTEGER NOT NULL`                  |
| `tags`            | `TEXT`                              |
| `links`           | `TEXT`                              |
| `banner_bg`       | `TEXT DEFAULT ''`                   |
| `is_top`          | `INTEGER DEFAULT 0`                 |
| `is_delete`       | `INTEGER DEFAULT 0`                 |
| `banner_position` | `TEXT DEFAULT 'center'`             |
| `content_id`      | `INTEGER`                           |

### `collaboration_bindings`

| 字段                 | SQLite 定义           |
| -------------------- | --------------------- |
| `content_id`         | `INTEGER PRIMARY KEY` |
| `content_created_at` | `INTEGER NOT NULL`    |
| `server_url`         | `TEXT NOT NULL`       |
| `document_id`        | `TEXT NOT NULL`       |
| `source_type`        | `TEXT`                |
| `source_id`          | `INTEGER`             |
| `source_title`       | `TEXT`                |

### `pdfs`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`    | `INTEGER NOT NULL`                  |
| `update_time`    | `INTEGER NOT NULL`                  |
| `tags`           | `TEXT`                              |
| `content`        | `TEXT`                              |
| `is_local`       | `INTEGER NOT NULL`                  |
| `category`       | `TEXT DEFAULT 'default'`            |
| `file_name`      | `TEXT`                              |
| `file_path`      | `TEXT`                              |
| `remote_url`     | `TEXT`                              |
| `page_count`     | `INTEGER`                           |
| `last_open_time` | `INTEGER`                           |
| `last_page`      | `INTEGER`                           |

### `pdf_annotations`

| 字段                 | SQLite 定义                         |
| -------------------- | ----------------------------------- |
| `id`                 | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`        | `INTEGER NOT NULL`                  |
| `update_time`        | `INTEGER NOT NULL`                  |
| `pdf_id`             | `INTEGER NOT NULL`                  |
| `page_num`           | `INTEGER NOT NULL`                  |
| `annotation_payload` | `TEXT NOT NULL`                     |
| `color`              | `TEXT`                              |
| `notes`              | `TEXT NOT NULL`                     |
| `type`               | `TEXT`                              |
| `area_data`          | `TEXT`                              |

### `pdf_bookmarks`

| 字段               | SQLite 定义                         |
| ------------------ | ----------------------------------- |
| `id`               | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`      | `INTEGER NOT NULL`                  |
| `update_time`      | `INTEGER NOT NULL`                  |
| `pdf_id`           | `INTEGER NOT NULL`                  |
| `bookmark_payload` | `TEXT NOT NULL`                     |

### `daily_notes`

| 字段         | SQLite 定义                         |
| ------------ | ----------------------------------- |
| `id`         | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `date`       | `TEXT NOT NULL`                     |
| `content_id` | `INTEGER`                           |

### `diary_entries`

| 字段          | SQLite 定义                                                   |
| ------------- | ------------------------------------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL`                  |
| `type`        | `TEXT NOT NULL CHECK(type IN ('daily', 'weekly', 'monthly'))` |
| `date`        | `TEXT NOT NULL UNIQUE`                                        |
| `content_id`  | `INTEGER`                                                     |
| `weather`     | `TEXT`                                                        |
| `mood`        | `TEXT`                                                        |
| `tags`        | `TEXT DEFAULT '[]'`                                           |
| `word_count`  | `INTEGER DEFAULT 0`                                           |
| `create_time` | `INTEGER NOT NULL`                                            |
| `update_time` | `INTEGER NOT NULL`                                            |

### `diary_segments`

| 字段          | SQLite 定义                                  |
| ------------- | -------------------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL` |
| `diary_id`    | `INTEGER NOT NULL`                           |
| `content_id`  | `INTEGER NOT NULL`                           |
| `tags`        | `TEXT DEFAULT '[]'`                          |
| `create_time` | `INTEGER NOT NULL`                           |
| `update_time` | `INTEGER NOT NULL`                           |

### `diary_tag_settings`

| 字段          | SQLite 定义                 |
| ------------- | --------------------------- |
| `name`        | `TEXT PRIMARY KEY NOT NULL` |
| `color`       | `TEXT NOT NULL`             |
| `sort`        | `INTEGER DEFAULT 0`         |
| `create_time` | `INTEGER NOT NULL`          |
| `update_time` | `INTEGER NOT NULL`          |

### `home_panel_layout`

首页面板布局：用户调整过的顺序与隐藏；没有记录的面板按默认顺序排在末尾。

| 字段          | SQLite 定义                  |
| ------------- | ---------------------------- |
| `panel_id`    | `TEXT PRIMARY KEY NOT NULL`  |
| `sort`        | `INTEGER NOT NULL`           |
| `hidden`      | `INTEGER NOT NULL DEFAULT 0` |
| `update_time` | `INTEGER NOT NULL`           |

### `workspace_preferences`

工作区偏好：随工作区保存与同步的界面设置（关掉的功能、首次启动引导状态），整份读写。

| 字段          | SQLite 定义                 |
| ------------- | --------------------------- |
| `key`         | `TEXT PRIMARY KEY NOT NULL` |
| `value`       | `TEXT NOT NULL`             |
| `update_time` | `INTEGER NOT NULL`          |

### `operation`

| 字段                     | SQLite 定义                         |
| ------------------------ | ----------------------------------- |
| `id`                     | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `operation_time`         | `INTEGER NOT NULL`                  |
| `operation_id`           | `INTEGER`                           |
| `operation_content_type` | `TEXT`                              |
| `operation_action`       | `TEXT`                              |
| `subject`                | `TEXT`                              |

### `operation_daily_counts`

| 字段        | SQLite 定义                 |
| ----------- | --------------------------- |
| `date`      | `TEXT PRIMARY KEY NOT NULL` |
| `count`     | `INTEGER NOT NULL`          |
| `start_ms`  | `INTEGER`                   |
| `end_ms`    | `INTEGER`                   |
| `time_zone` | `TEXT`                      |

### `statistic`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `date`           | `TEXT NOT NULL`                     |
| `statistic_type` | `TEXT NOT NULL`                     |
| `content`        | `TEXT NOT NULL`                     |

### `video_note_item`

| 字段            | SQLite 定义                         |
| --------------- | ----------------------------------- |
| `id`            | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`   | `INTEGER NOT NULL`                  |
| `update_time`   | `INTEGER NOT NULL`                  |
| `video_note_id` | `INTEGER NOT NULL`                  |
| `content_id`    | `INTEGER NOT NULL`                  |
| `title`         | `TEXT NOT NULL DEFAULT ''`          |

### `video_notes`

| 字段                       | SQLite 定义                         |
| -------------------------- | ----------------------------------- |
| `id`                       | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`              | `INTEGER NOT NULL`                  |
| `update_time`              | `INTEGER NOT NULL`                  |
| `meta_info`                | `TEXT NOT NULL`                     |
| `description`              | `TEXT DEFAULT ''`                   |
| `transcript`               | `TEXT DEFAULT ''`                   |
| `transcript_segments`      | `TEXT DEFAULT ''`                   |
| `transcript_word_segments` | `TEXT DEFAULT ''`                   |
| `summary`                  | `TEXT DEFAULT ''`                   |
| `highlights`               | `TEXT DEFAULT '[]'`                 |
| `insights`                 | `TEXT DEFAULT ''`                   |
| `speakers`                 | `TEXT DEFAULT ''`                   |

### `audio_note_entries`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |
| `source_id`   | `INTEGER NOT NULL`                  |
| `content_id`  | `INTEGER NOT NULL`                  |
| `title`       | `TEXT NOT NULL DEFAULT ''`          |

### `audio_note_sources`

| 字段                       | SQLite 定义                         |
| -------------------------- | ----------------------------------- |
| `id`                       | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`              | `INTEGER NOT NULL`                  |
| `update_time`              | `INTEGER NOT NULL`                  |
| `meta_info`                | `TEXT NOT NULL`                     |
| `duration_ms`              | `INTEGER`                           |
| `transcript`               | `TEXT DEFAULT ''`                   |
| `transcript_segments`      | `TEXT DEFAULT ''`                   |
| `transcript_word_segments` | `TEXT DEFAULT ''`                   |
| `speakers`                 | `TEXT DEFAULT ''`                   |
| `insights`                 | `TEXT DEFAULT ''`                   |

### `chat_group`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `name`        | `TEXT NOT NULL`                     |
| `parent_id`   | `INTEGER`                           |
| `order_index` | `INTEGER DEFAULT 0`                 |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `chat_session`

| 字段            | SQLite 定义                       |
| --------------- | --------------------------------- |
| `id`            | `TEXT PRIMARY KEY NOT NULL`       |
| `scope`         | `TEXT NOT NULL`                   |
| `domain_ref`    | `TEXT`                            |
| `session_file`  | `TEXT NOT NULL`                   |
| `cwd`           | `TEXT NOT NULL DEFAULT ''`        |
| `title`         | `TEXT NOT NULL DEFAULT ''`        |
| `title_dirty`   | `INTEGER NOT NULL DEFAULT 0`      |
| `group_id`      | `INTEGER`                         |
| `order_num`     | `INTEGER`                         |
| `archived`      | `INTEGER NOT NULL DEFAULT 0`      |
| `source`        | `TEXT NOT NULL DEFAULT 'desktop'` |
| `message_count` | `INTEGER NOT NULL DEFAULT 0`      |
| `create_time`   | `INTEGER NOT NULL`                |
| `update_time`   | `INTEGER NOT NULL`                |

### `content_links`

正文之间的显式连接（无向边，一行一条；`content_id` 恒为较小一侧）。连接绑定 `contents.id`，共用同一份正文的身份（卡片、文章、项目文档、日记及其投影）共享同一组连接。

| 字段                | SQLite 定义        |
| ------------------- | ------------------ |
| `content_id`        | `INTEGER NOT NULL` |
| `target_content_id` | `INTEGER NOT NULL` |
| `create_time`       | `INTEGER NOT NULL` |

### `data_tables`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`    | `INTEGER NOT NULL`                  |
| `update_time`    | `INTEGER NOT NULL`                  |
| `columns`        | `TEXT NOT NULL`                     |
| `rows`           | `TEXT NOT NULL`                     |
| `active_view_id` | `INTEGER`                           |
| `ref_count`      | `INTEGER DEFAULT 1`                 |

### `data_table_views`

数据表视图。`config` 为 JSON：公共键（columnOrder / rowOrder / columnWidths / groupBy / sorts / filters / footer）在顶层，视图专属配置在 `viewOptions`（键为视图 type：gallery / calendar / kanban…，值由该视图解释）；查询时不要整列返回。

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `table_id`    | `INTEGER NOT NULL`                  |
| `name`        | `TEXT NOT NULL`                     |
| `type`        | `TEXT NOT NULL`                     |
| `config`      | `TEXT NOT NULL`                     |
| `sort_order`  | `INTEGER NOT NULL`                  |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `data_table_pending_releases`

引用计数归零但暂缓删除的数据表登记（`data_tables.id`）。开库时先按实际引用对账（database_item / project_item / 正文 database 节点 / 本机协作私有块），仍被引用的按引用数复活，超过宽限期且无引用才物理删除表与视图。

| 字段          | SQLite 定义           |
| ------------- | --------------------- |
| `table_id`    | `INTEGER PRIMARY KEY` |
| `released_at` | `INTEGER NOT NULL`    |

### `data_table_queries`

只读查询数据库定义；生成结果不落入 data_tables 的 rows 或 columns。definition 保存 version、language、code 与可选 params；revision 用于查询定义的条件更新。

| 字段          | SQLite 定义                                                        |
| ------------- | ------------------------------------------------------------------ |
| `table_id`    | `INTEGER PRIMARY KEY REFERENCES data_tables(id) ON DELETE CASCADE` |
| `definition`  | `TEXT NOT NULL`                                                    |
| `revision`    | `INTEGER NOT NULL DEFAULT 1`                                       |
| `update_time` | `INTEGER NOT NULL`                                                 |

### `database_item`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`    | `INTEGER NOT NULL`                  |
| `update_time`    | `INTEGER NOT NULL`                  |
| `title`          | `TEXT NOT NULL`                     |
| `desc`           | `TEXT`                              |
| `archived`       | `INTEGER DEFAULT 0`                 |
| `pinned`         | `INTEGER DEFAULT 0`                 |
| `data_table_id`  | `INTEGER NOT NULL DEFAULT 0`        |
| `last_open_time` | `INTEGER`                           |

### `project`

| 字段                | SQLite 定义                         |
| ------------------- | ----------------------------------- |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`       | `INTEGER NOT NULL`                  |
| `update_time`       | `INTEGER NOT NULL`                  |
| `title`             | `TEXT NOT NULL`                     |
| `desc`              | `TEXT`                              |
| `children`          | `TEXT`                              |
| `archived`          | `INTEGER DEFAULT 0`                 |
| `pinned`            | `INTEGER DEFAULT 0`                 |
| `project_type`      | `TEXT DEFAULT 'document-tree'`      |
| `data_table_id`     | `INTEGER DEFAULT 0`                 |
| `last_open_time`    | `INTEGER`                           |
| `last_open_item_id` | `INTEGER`                           |

### `project_item`

| 字段                     | SQLite 定义                         |
| ------------------------ | ----------------------------------- |
| `id`                     | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`            | `INTEGER NOT NULL`                  |
| `update_time`            | `INTEGER NOT NULL`                  |
| `title`                  | `TEXT NOT NULL`                     |
| `children`               | `TEXT`                              |
| `parents`                | `TEXT`                              |
| `projects`               | `TEXT`                              |
| `ref_type`               | `TEXT`                              |
| `ref_id`                 | `INTEGER`                           |
| `project_item_type`      | `TEXT DEFAULT 'document'`           |
| `content_id`             | `INTEGER`                           |
| `white_board_content_id` | `INTEGER`                           |
| `tags`                   | `TEXT NOT NULL DEFAULT '[]'`        |

### `migration_meta`

| 字段    | SQLite 定义                 |
| ------- | --------------------------- |
| `key`   | `TEXT PRIMARY KEY NOT NULL` |
| `value` | `TEXT NOT NULL`             |

### `web_link`

| 字段          | SQLite 定义                                               |
| ------------- | --------------------------------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT`                       |
| `create_time` | `INTEGER NOT NULL`                                        |
| `update_time` | `INTEGER NOT NULL`                                        |
| `title`       | `TEXT NOT NULL`                                           |
| `url`         | `TEXT NOT NULL`                                           |
| `source_type` | `TEXT NOT NULL CHECK(source_type IN ('remote', 'local'))` |

### `web_clip`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |
| `content_id`  | `INTEGER NOT NULL`                  |
| `url`         | `TEXT NOT NULL`                     |
| `title`       | `TEXT NOT NULL`                     |

### `web_note`

| 字段              | SQLite 定义                         |
| ----------------- | ----------------------------------- |
| `id`              | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`     | `INTEGER NOT NULL`                  |
| `update_time`     | `INTEGER NOT NULL`                  |
| `project_item_id` | `INTEGER NOT NULL`                  |
| `content_id`      | `INTEGER NOT NULL`                  |
| `title`           | `TEXT NOT NULL`                     |

### `web_view_preference`

| 字段                   | SQLite 定义           |
| ---------------------- | --------------------- |
| `project_item_id`      | `INTEGER PRIMARY KEY` |
| `preferred_content_id` | `INTEGER`             |

### `entity_lineage`

谱系：「A 衍生出 B」中推导不出的事实，`src_id` / `dst_id` 均为文本。`relation`：`derived` / `saved_from` / `clipped_from` / `excerpt_of` / `upgraded_to`（立项来源 → Notebook）/ `discussed_in`（发起来源 → 对话）/ `distilled_from`（洞见涉及的笔记 → 据此新写的卡片）；端点 kind 含 `plugin-entity`、`vl-project`。

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `src_kind`    | `TEXT NOT NULL`                     |
| `src_id`      | `TEXT NOT NULL`                     |
| `src_anchor`  | `TEXT`                              |
| `dst_kind`    | `TEXT NOT NULL`                     |
| `dst_id`      | `TEXT NOT NULL`                     |
| `relation`    | `TEXT NOT NULL`                     |
| `create_time` | `INTEGER NOT NULL`                  |

### `resource_sync_blacklist`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `file_name`   | `TEXT NOT NULL UNIQUE`              |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `publish_selections`

| 字段           | SQLite 定义                         |
| -------------- | ----------------------------------- |
| `id`           | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `content_type` | `TEXT NOT NULL`                     |
| `content_id`   | `INTEGER NOT NULL`                  |
| `parent_path`  | `TEXT DEFAULT ''`                   |
| `selected`     | `INTEGER DEFAULT 1`                 |
| `update_time`  | `INTEGER NOT NULL`                  |

### `publish_history`

| 字段           | SQLite 定义                         |
| -------------- | ----------------------------------- |
| `id`           | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `file_path`    | `TEXT NOT NULL UNIQUE`              |
| `content_hash` | `TEXT NOT NULL`                     |
| `source_type`  | `TEXT`                              |
| `source_id`    | `INTEGER`                           |
| `publish_time` | `INTEGER NOT NULL`                  |

### `transcriptions`

| 字段                   | SQLite 定义                         |
| ---------------------- | ----------------------------------- |
| `id`                   | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `source_type`          | `TEXT NOT NULL`                     |
| `source_id`            | `INTEGER`                           |
| `source_path`          | `TEXT NOT NULL`                     |
| `create_time`          | `INTEGER NOT NULL`                  |
| `update_time`          | `INTEGER NOT NULL`                  |
| `text`                 | `TEXT NOT NULL`                     |
| `language`             | `TEXT NOT NULL`                     |
| `language_probability` | `REAL NOT NULL`                     |
| `duration`             | `REAL NOT NULL`                     |
| `processing_time`      | `REAL NOT NULL`                     |
| `model_size`           | `TEXT NOT NULL`                     |
| `segments`             | `TEXT NOT NULL`                     |
| `word_segments`        | `TEXT`                              |
| `ref_count`            | `INTEGER DEFAULT 1`                 |

### `todo_group`

| 字段          | SQLite 定义                                              |
| ------------- | -------------------------------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT`                      |
| `title`       | `TEXT NOT NULL`                                          |
| `color`       | `TEXT`                                                   |
| `sort_index`  | `INTEGER NOT NULL DEFAULT 0`                             |
| `is_archived` | `INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))` |
| `create_time` | `INTEGER NOT NULL`                                       |
| `update_time` | `INTEGER NOT NULL`                                       |
| `is_system`   | `INTEGER NOT NULL DEFAULT 0`                             |
| `system_type` | `TEXT`                                                   |

### `todo_item`

| 字段                     | SQLite 定义                                                                      |
| ------------------------ | -------------------------------------------------------------------------------- |
| `id`                     | `INTEGER PRIMARY KEY AUTOINCREMENT`                                              |
| `group_id`               | `INTEGER NOT NULL`                                                               |
| `parent_id`              | `INTEGER`                                                                        |
| `title`                  | `TEXT NOT NULL`                                                                  |
| `description_content_id` | `INTEGER`                                                                        |
| `is_completed`           | `INTEGER NOT NULL DEFAULT 0 CHECK(is_completed IN (0,1))`                        |
| `due_at`                 | `INTEGER`                                                                        |
| `completed_at`           | `INTEGER`                                                                        |
| `sort_index`             | `INTEGER NOT NULL DEFAULT 0`                                                     |
| `is_archived`            | `INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))`                         |
| `create_time`            | `INTEGER NOT NULL`                                                               |
| `update_time`            | `INTEGER NOT NULL`                                                               |
| `type`                   | `TEXT NOT NULL DEFAULT 'normal'`                                                 |
| `start_at`               | `INTEGER`                                                                        |
| `remind_before`          | `INTEGER`                                                                        |
| `priority`               | `TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('none','low','medium','high'))` |
| `tags`                   | `TEXT NOT NULL DEFAULT '[]'`                                                     |
| `document_task_origin`   | `TEXT`                                                                           |

### `todo_note_link`

| 字段                   | SQLite 定义                         |
| ---------------------- | ----------------------------------- |
| `id`                   | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `todo_id`              | `INTEGER NOT NULL`                  |
| `content_id`           | `INTEGER NOT NULL`                  |
| `title`                | `TEXT`                              |
| `type`                 | `TEXT`                              |
| `sort_index`           | `INTEGER NOT NULL DEFAULT 0`        |
| `create_time`          | `INTEGER NOT NULL`                  |
| `update_time`          | `INTEGER NOT NULL`                  |
| `document_task_origin` | `TEXT`                              |

### `todo_recurrence`

| 字段               | SQLite 定义                         |
| ------------------ | ----------------------------------- |
| `id`               | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `todo_item_id`     | `INTEGER NOT NULL UNIQUE`           |
| `type`             | `TEXT NOT NULL`                     |
| `interval`         | `INTEGER NOT NULL DEFAULT 1`        |
| `weekdays`         | `TEXT`                              |
| `month_day`        | `INTEGER`                           |
| `year_month`       | `INTEGER`                           |
| `year_day`         | `INTEGER`                           |
| `exclude_holidays` | `INTEGER NOT NULL DEFAULT 0`        |
| `start_date`       | `INTEGER NOT NULL`                  |
| `end_date`         | `INTEGER`                           |
| `create_time`      | `INTEGER NOT NULL`                  |
| `update_time`      | `INTEGER NOT NULL`                  |
| `max_occurrences`  | `INTEGER`                           |

### `todo_recurrence_completion`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `recurrence_id`  | `INTEGER NOT NULL`                  |
| `scheduled_date` | `INTEGER NOT NULL`                  |
| `completed_at`   | `INTEGER`                           |
| `skipped`        | `INTEGER NOT NULL DEFAULT 0`        |
| `create_time`    | `INTEGER NOT NULL`                  |

### `todo_calendar_mapping`

| 字段                | SQLite 定义                         |
| ------------------- | ----------------------------------- |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `todo_item_id`      | `INTEGER NOT NULL`                  |
| `calendar_event_id` | `INTEGER NOT NULL`                  |
| `sync_type`         | `TEXT NOT NULL`                     |
| `recurrence_date`   | `INTEGER`                           |
| `create_time`       | `INTEGER NOT NULL`                  |

### `doc_task_settings`

文档待办（正文勾选项）的用户设置：`kind='excluded'` 为整篇不收集（`task_id` 为空串），`kind='promoted'` 为该项已转为独立待办 `todo_item_id`。勾选项本身不在主库（以正文为准）。

| 字段           | SQLite 定义                                            |
| -------------- | ------------------------------------------------------ |
| `id`           | `INTEGER PRIMARY KEY AUTOINCREMENT`                    |
| `content_id`   | `INTEGER NOT NULL`                                     |
| `task_id`      | `TEXT NOT NULL DEFAULT ''`                             |
| `kind`         | `TEXT NOT NULL CHECK(kind IN ('excluded','promoted'))` |
| `todo_item_id` | `INTEGER`                                              |
| `create_time`  | `INTEGER NOT NULL`                                     |

### `doc_task_group_names`

项目曾用名随主库保存，用于镜像重建与同步下载后的正文改名；创建时间防止项目 ID 重用时误认旧名。全库唯一复合主键表：`(group_id, group_created_at, title)` 三字段联合主键，即同一项目同一时点只存一份曾用名。

| 字段               | SQLite 定义        |
| ------------------ | ------------------ |
| `group_id`         | `INTEGER NOT NULL` |
| `group_created_at` | `INTEGER NOT NULL` |
| `title`            | `TEXT NOT NULL`    |

### `pomodoro_presets`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `name`           | `TEXT NOT NULL`                     |
| `mode`           | `TEXT NOT NULL`                     |
| `duration_min`   | `INTEGER NOT NULL DEFAULT 25`       |
| `sort_order`     | `INTEGER NOT NULL DEFAULT 0`        |
| `archived`       | `INTEGER NOT NULL DEFAULT 0`        |
| `create_time`    | `INTEGER NOT NULL`                  |
| `update_time`    | `INTEGER NOT NULL`                  |
| `rounds`         | `INTEGER NOT NULL DEFAULT 1`        |
| `break_min`      | `INTEGER NOT NULL DEFAULT 5`        |
| `long_break_min` | `INTEGER NOT NULL DEFAULT 15`       |
| `auto_advance`   | `INTEGER NOT NULL DEFAULT 1`        |

### `pomodoro_sessions`

| 字段             | SQLite 定义                         |
| ---------------- | ----------------------------------- |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `preset_id`      | `INTEGER NOT NULL`                  |
| `start_time`     | `INTEGER NOT NULL`                  |
| `end_time`       | `INTEGER`                           |
| `expected_ms`    | `INTEGER`                           |
| `focus_ms`       | `INTEGER NOT NULL DEFAULT 0`        |
| `pause_total_ms` | `INTEGER NOT NULL DEFAULT 0`        |
| `pause_count`    | `INTEGER NOT NULL DEFAULT 0`        |
| `pauses`         | `TEXT NOT NULL DEFAULT '[]'`        |
| `status`         | `TEXT NOT NULL`                     |
| `create_time`    | `INTEGER NOT NULL`                  |
| `update_time`    | `INTEGER NOT NULL`                  |
| `bound_event_id` | `INTEGER`                           |
| `bound_todo_id`  | `INTEGER`                           |
| `bound_title`    | `TEXT`                              |
| `calendar_plan`  | `TEXT`                              |
| `cycle_id`       | `INTEGER`                           |
| `cycle_round`    | `INTEGER`                           |

### `pomodoro_calendar_mapping`

| 字段                  | SQLite 定义                         |
| --------------------- | ----------------------------------- |
| `id`                  | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `pomodoro_session_id` | `INTEGER NOT NULL`                  |
| `calendar_event_id`   | `INTEGER NOT NULL`                  |
| `create_time`         | `INTEGER NOT NULL`                  |

### `calendar_group`

| 字段              | SQLite 定义                         |
| ----------------- | ----------------------------------- |
| `id`              | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `name`            | `TEXT NOT NULL`                     |
| `is_system`       | `INTEGER DEFAULT 0`                 |
| `order_index`     | `INTEGER DEFAULT 0`                 |
| `create_time`     | `INTEGER NOT NULL`                  |
| `update_time`     | `INTEGER NOT NULL`                  |
| `parent_group_id` | `INTEGER DEFAULT NULL`              |
| `system_key`      | `TEXT`                              |

### `calendar`

| 字段                     | SQLite 定义                         |
| ------------------------ | ----------------------------------- |
| `id`                     | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`            | `INTEGER NOT NULL`                  |
| `update_time`            | `INTEGER NOT NULL`                  |
| `title`                  | `TEXT NOT NULL`                     |
| `color`                  | `TEXT NOT NULL`                     |
| `description_content_id` | `INTEGER DEFAULT 0`                 |
| `archived`               | `INTEGER DEFAULT 0`                 |
| `pinned`                 | `INTEGER DEFAULT 0`                 |
| `visible`                | `INTEGER DEFAULT 1`                 |
| `order_index`            | `INTEGER DEFAULT 0`                 |
| `group_id`               | `INTEGER DEFAULT NULL`              |
| `system_key`             | `TEXT`                              |

### `calendar_event`

| 字段                | SQLite 定义                         |
| ------------------- | ----------------------------------- |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`       | `INTEGER NOT NULL`                  |
| `update_time`       | `INTEGER NOT NULL`                  |
| `calendar_id`       | `INTEGER NOT NULL`                  |
| `title`             | `TEXT NOT NULL`                     |
| `detail_content_id` | `INTEGER DEFAULT 0`                 |
| `start_date`        | `INTEGER NOT NULL`                  |
| `end_date`          | `INTEGER`                           |
| `start_time`        | `INTEGER`                           |
| `end_time`          | `INTEGER`                           |
| `color`             | `TEXT`                              |
| `all_day`           | `INTEGER DEFAULT 0`                 |
| `todo_item_id`      | `INTEGER`                           |
| `start_utc_ms`      | `INTEGER`                           |
| `end_utc_ms`        | `INTEGER`                           |
| `start_time_zone`   | `TEXT`                              |
| `end_time_zone`     | `TEXT`                              |
| `location`          | `TEXT`                              |

独立定时日程的 UTC 毫秒与原始 IANA 时区按起止分别保存。历史行为空，按原日期和分钟读取；全天日程按日期读取。`location` 是用户填写的地点文字（也可能是会议链接），没有填为空。

### `weread_notebook`

已停用：微信读书改为插件后不再读写，下一版本删除；划线以 `excerpt`（`source_type = 'weread'`）为准。

| 字段                 | SQLite 定义                 |
| -------------------- | --------------------------- |
| `book_id`            | `TEXT PRIMARY KEY NOT NULL` |
| `title`              | `TEXT NOT NULL`             |
| `author`             | `TEXT`                      |
| `cover`              | `TEXT`                      |
| `intro`              | `TEXT`                      |
| `category`           | `TEXT`                      |
| `publisher`          | `TEXT`                      |
| `isbn`               | `TEXT`                      |
| `total_words`        | `INTEGER`                   |
| `rating`             | `TEXT`                      |
| `book_type`          | `INTEGER`                   |
| `publish_time`       | `TEXT`                      |
| `note_count`         | `INTEGER DEFAULT 0`         |
| `review_count`       | `INTEGER DEFAULT 0`         |
| `bookmark_count`     | `INTEGER DEFAULT 0`         |
| `archive_name`       | `TEXT`                      |
| `last_read_date`     | `TEXT`                      |
| `url`                | `TEXT`                      |
| `pc_url`             | `TEXT`                      |
| `reading_progress`   | `REAL DEFAULT 0`            |
| `reading_time`       | `INTEGER DEFAULT 0`         |
| `reading_book_date`  | `INTEGER DEFAULT 0`         |
| `finished_date`      | `INTEGER DEFAULT 0`         |
| `marked_status`      | `INTEGER DEFAULT 0`         |
| `total_read_day`     | `INTEGER DEFAULT 0`         |
| `continue_read_days` | `INTEGER DEFAULT 0`         |
| `reading_status`     | `INTEGER DEFAULT 0`         |
| `synckey_highlights` | `INTEGER`                   |
| `synckey_reviews`    | `INTEGER`                   |
| `synckey_progress`   | `INTEGER`                   |
| `chapter_highlights` | `TEXT`                      |
| `book_review`        | `TEXT`                      |
| `created_at`         | `INTEGER NOT NULL`          |
| `updated_at`         | `INTEGER NOT NULL`          |

### `weread_config`

已停用，同 `weread_notebook`。

| 字段         | SQLite 定义                 |
| ------------ | --------------------------- |
| `key`        | `TEXT PRIMARY KEY NOT NULL` |
| `value`      | `TEXT`                      |
| `updated_at` | `INTEGER NOT NULL`          |

### `excerpt`

摘录：外部来源的划线，一条一行，由提供方写入——`source_type` 为 `web`（浏览器插件网页划线）或插件 ID（如 `weread`）；`is_deleted = 1` 表示源端已删除（保留原文）。展示用提供方名称（`excerpt_provider.label`）· `source_title` · `location`；`anchor` 是提供方私有定位。网页来源的 `source_title` 是页面显示名（见 `web_page`）。

| 字段           | SQLite 定义                         |
| -------------- | ----------------------------------- |
| `id`           | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `source_type`  | `TEXT NOT NULL`                     |
| `source_key`   | `TEXT NOT NULL`                     |
| `source_title` | `TEXT NOT NULL DEFAULT ''`          |
| `external_id`  | `TEXT NOT NULL`                     |
| `quote`        | `TEXT NOT NULL`                     |
| `note`         | `TEXT NOT NULL DEFAULT ''`          |
| `anchor`       | `TEXT`                              |
| `color`        | `TEXT`                              |
| `source_time`  | `INTEGER`                           |
| `create_time`  | `INTEGER NOT NULL`                  |
| `update_time`  | `INTEGER NOT NULL`                  |
| `is_deleted`   | `INTEGER NOT NULL DEFAULT 0`        |
| `location`     | `TEXT NOT NULL DEFAULT ''`          |
| `url`          | `TEXT`                              |

### `excerpt_provider`

摘录提供方名称，按 `source_type` 一行；插件停用或卸载后仍用于显示来源。

| 字段          | SQLite 定义                 |
| ------------- | --------------------------- |
| `source_type` | `TEXT PRIMARY KEY NOT NULL` |
| `label`       | `TEXT NOT NULL`             |
| `update_time` | `INTEGER NOT NULL`          |

### `web_page`

浏览器伴读标注过或存过笔记的网页，按页一行；`url` 同 `excerpt.source_key`。显示名 = `custom_title`（用户起的名）否则 `page_title`（网页标题），并写进该页摘录的 `source_title`。

| 字段           | SQLite 定义                 |
| -------------- | --------------------------- |
| `url`          | `TEXT PRIMARY KEY NOT NULL` |
| `host`         | `TEXT NOT NULL`             |
| `page_title`   | `TEXT NOT NULL DEFAULT ''`  |
| `custom_title` | `TEXT`                      |
| `create_time`  | `INTEGER NOT NULL`          |
| `update_time`  | `INTEGER NOT NULL`          |

### `flashcard_decks`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `name`        | `TEXT NOT NULL`                     |
| `description` | `TEXT DEFAULT ''`                   |
| `cover_color` | `TEXT DEFAULT '#2563eb'`            |
| `emoji`       | `TEXT DEFAULT '🧠'`                 |
| `sort_order`  | `INTEGER DEFAULT 0`                 |
| `meta`        | `TEXT`                              |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `flashcards`

| 字段                | SQLite 定义                                            |
| ------------------- | ------------------------------------------------------ |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT`                    |
| `deck_id`           | `INTEGER NOT NULL`                                     |
| `type`              | `TEXT NOT NULL`                                        |
| `prompt`            | `TEXT NOT NULL`                                        |
| `detail`            | `TEXT DEFAULT ''`                                      |
| `data`              | `TEXT NOT NULL`                                        |
| `tags`              | `TEXT DEFAULT '[]'`                                    |
| `difficulty`        | `TEXT DEFAULT 'standard'`                              |
| `due_time`          | `INTEGER NOT NULL`                                     |
| `last_review_time`  | `INTEGER`                                              |
| `review_count`      | `INTEGER DEFAULT 0`                                    |
| `memory_stability`  | `REAL`                                                 |
| `memory_difficulty` | `REAL`                                                 |
| `status`            | `TEXT DEFAULT 'new'`                                   |
| `reference_summary` | `TEXT`                                                 |
| `create_time`       | `INTEGER NOT NULL`                                     |
| `update_time`       | `INTEGER NOT NULL`                                     |
| `schedule_seed`     | `TEXT`                                                 |
| `suspended`         | `INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1))` |

### `flashcard_reviews`

| 字段               | SQLite 定义                         |
| ------------------ | ----------------------------------- |
| `id`               | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `card_id`          | `INTEGER NOT NULL`                  |
| `deck_id`          | `INTEGER NOT NULL`                  |
| `rating`           | `TEXT NOT NULL`                     |
| `review_time`      | `INTEGER NOT NULL`                  |
| `interval`         | `INTEGER NOT NULL`                  |
| `stability`        | `REAL NOT NULL DEFAULT 0`           |
| `difficulty`       | `REAL NOT NULL DEFAULT 0`           |
| `notes`            | `TEXT`                              |
| `schedule_version` | `INTEGER`                           |

### `flashcard_references`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `card_id`     | `INTEGER NOT NULL`                  |
| `content_id`  | `INTEGER NOT NULL`                  |
| `ref_type`    | `TEXT NOT NULL`                     |
| `title`       | `TEXT NOT NULL`                     |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `walk_visits`

漫步重温记录：按实体地址（kind + entity_id）记录上次被漫步到的时间与屏蔽状态。

| 字段             | SQLite 定义                  |
| ---------------- | ---------------------------- |
| `kind`           | `TEXT NOT NULL`              |
| `entity_id`      | `INTEGER NOT NULL`           |
| `last_seen_time` | `INTEGER NOT NULL`           |
| `seen_count`     | `INTEGER NOT NULL DEFAULT 0` |
| `muted`          | `INTEGER NOT NULL DEFAULT 0` |
| `create_time`    | `INTEGER NOT NULL`           |
| `update_time`    | `INTEGER NOT NULL`           |

主键：`(kind, entity_id)`。

### `walk_daily_decks`

今日漫步牌堆：按本地日期缓存当天抽出的 5 张（items 为 WalkItem JSON），保证当天重进不换牌；cursor 为已翻过的张数。

| 字段          | SQLite 定义                  |
| ------------- | ---------------------------- |
| `date`        | `TEXT PRIMARY KEY NOT NULL`  |
| `items`       | `TEXT NOT NULL`              |
| `cursor`      | `INTEGER NOT NULL DEFAULT 0` |
| `create_time` | `INTEGER NOT NULL`           |
| `update_time` | `INTEGER NOT NULL`           |

### `vibe_learning_project`

| 字段                | SQLite 定义                         |
| ------------------- | ----------------------------------- |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`       | `INTEGER NOT NULL`                  |
| `update_time`       | `INTEGER NOT NULL`                  |
| `title`             | `TEXT NOT NULL`                     |
| `desc`              | `TEXT`                              |
| `archived`          | `INTEGER DEFAULT 0`                 |
| `pinned`            | `INTEGER DEFAULT 0`                 |
| `last_open_time`    | `INTEGER`                           |
| `last_open_kind`    | `TEXT`                              |
| `last_open_item_id` | `INTEGER`                           |

### `vibe_learning_resources`

`source_type`：`local` / `remote` / `note`（已有笔记，`source_meta_info.contentId`）/ `material`（外部材料快照，`source_meta_info.refs` 为摘录 / PDF 标注 / 剪藏）；其他值为在线视频提供方插件 ID（如 `bilibili`、`youtube`），`source_meta_info` 是该插件的视频引用加 `title` / `thumbnail`。

| 字段                  | SQLite 定义                         |
| --------------------- | ----------------------------------- |
| `id`                  | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `project_id`          | `INTEGER NOT NULL`                  |
| `sort_index`          | `INTEGER NOT NULL DEFAULT 0`        |
| `create_time`         | `INTEGER NOT NULL`                  |
| `update_time`         | `INTEGER NOT NULL`                  |
| `name`                | `TEXT NOT NULL`                     |
| `original_path`       | `TEXT NOT NULL`                     |
| `markdown_path`       | `TEXT`                              |
| `resource_type`       | `TEXT NOT NULL`                     |
| `file_size`           | `INTEGER`                           |
| `duration`            | `INTEGER`                           |
| `source_type`         | `TEXT`                              |
| `source_meta_info`    | `TEXT`                              |
| `transcript_segments` | `TEXT`                              |

### `vl_note`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |
| `project_id`  | `INTEGER NOT NULL`                  |
| `content_id`  | `INTEGER NOT NULL`                  |
| `title`       | `TEXT NOT NULL`                     |
| `type`        | `TEXT NOT NULL DEFAULT 'note'`      |

### `vl_quiz_set`

| 字段           | SQLite 定义                         |
| -------------- | ----------------------------------- |
| `id`           | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `project_id`   | `INTEGER NOT NULL`                  |
| `name`         | `TEXT NOT NULL`                     |
| `description`  | `TEXT DEFAULT ''`                   |
| `emoji`        | `TEXT DEFAULT '📝'`                 |
| `resource_ids` | `TEXT DEFAULT '[]'`                 |
| `prompt`       | `TEXT`                              |
| `create_time`  | `INTEGER NOT NULL`                  |
| `update_time`  | `INTEGER NOT NULL`                  |

### `vl_quiz_item`

| 字段          | SQLite 定义                         |
| ------------- | ----------------------------------- |
| `id`          | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `quiz_set_id` | `INTEGER NOT NULL`                  |
| `type`        | `TEXT NOT NULL`                     |
| `prompt`      | `TEXT NOT NULL`                     |
| `detail`      | `TEXT DEFAULT '[]'`                 |
| `data`        | `TEXT NOT NULL`                     |
| `tags`        | `TEXT DEFAULT '[]'`                 |
| `difficulty`  | `TEXT DEFAULT 'standard'`           |
| `sort_order`  | `INTEGER DEFAULT 0`                 |
| `create_time` | `INTEGER NOT NULL`                  |
| `update_time` | `INTEGER NOT NULL`                  |

### `vl_quiz_record`

| 字段            | SQLite 定义                         |
| --------------- | ----------------------------------- |
| `id`            | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `quiz_set_id`   | `INTEGER NOT NULL`                  |
| `project_id`    | `INTEGER NOT NULL`                  |
| `score`         | `REAL NOT NULL`                     |
| `correct_count` | `INTEGER NOT NULL`                  |
| `total_count`   | `INTEGER NOT NULL`                  |
| `answers`       | `TEXT NOT NULL`                     |
| `duration`      | `INTEGER NOT NULL`                  |
| `create_time`   | `INTEGER NOT NULL`                  |

### `content_import_origins`

导入来源的原始时间与属性，和 Tau 的创建/修改时间分开保存；正文删除时级联清理。properties 是有预算的 JSON，不包含正文或资源字节。

| 字段          | SQLite 定义                                                     |
| ------------- | --------------------------------------------------------------- |
| `content_id`  | `INTEGER PRIMARY KEY REFERENCES contents(id) ON DELETE CASCADE` |
| `importer_id` | `TEXT NOT NULL`                                                 |
| `source_id`   | `TEXT NOT NULL`                                                 |
| `created_at`  | `INTEGER`                                                       |
| `updated_at`  | `INTEGER`                                                       |
| `properties`  | `TEXT NOT NULL DEFAULT '{}'`                                    |

### `whiteboard_documents`

白板文档检查点、页面映射或引用关系账；不直接查询完整二进制正文。

| 字段               | SQLite 定义                                                     |
| ------------------ | --------------------------------------------------------------- |
| `document_id`      | `TEXT PRIMARY KEY NOT NULL`                                     |
| `source_id`        | `TEXT NOT NULL`                                                 |
| `baseline_id`      | `TEXT NOT NULL`                                                 |
| `epoch`            | `INTEGER NOT NULL CHECK(epoch >= 0)`                            |
| `board_id`         | `INTEGER UNIQUE REFERENCES white_boards(id) ON DELETE RESTRICT` |
| `board_created_at` | `INTEGER`                                                       |
| `revision`         | `INTEGER NOT NULL CHECK(revision >= 0)`                         |
| `revision_hash`    | `TEXT NOT NULL`                                                 |
| `creation_hash`    | `TEXT NOT NULL`                                                 |
| `state`            | `BLOB NOT NULL`                                                 |
| `contracts`        | `TEXT NOT NULL`                                                 |
| `snapshot`         | `TEXT NOT NULL`                                                 |
| `create_time`      | `INTEGER NOT NULL`                                              |
| `update_time`      | `INTEGER NOT NULL`                                              |

### `whiteboard_document_pages`

白板文档检查点、页面映射或引用关系账；不直接查询完整二进制正文。

| 字段                 | SQLite 定义                                                                      |
| -------------------- | -------------------------------------------------------------------------------- |
| `document_id`        | `TEXT NOT NULL REFERENCES whiteboard_documents(document_id) ON DELETE RESTRICT`  |
| `page_id`            | `TEXT NOT NULL`                                                                  |
| `content_id`         | `INTEGER NOT NULL UNIQUE REFERENCES white_board_contents(id) ON DELETE RESTRICT` |
| `content_created_at` | `INTEGER NOT NULL`                                                               |
| `visible`            | `INTEGER NOT NULL CHECK(visible IN (0,1))`                                       |
| `page_index`         | `INTEGER NOT NULL`                                                               |

### `whiteboard_entity_relations`

白板文档检查点、页面映射或引用关系账；不直接查询完整二进制正文。

| 字段          | SQLite 定义                                                                     |
| ------------- | ------------------------------------------------------------------------------- |
| `document_id` | `TEXT NOT NULL REFERENCES whiteboard_documents(document_id) ON DELETE RESTRICT` |
| `root_id`     | `TEXT NOT NULL`                                                                 |
| `node_id`     | `TEXT NOT NULL`                                                                 |
| `slot`        | `TEXT NOT NULL`                                                                 |
| `source_id`   | `TEXT NOT NULL`                                                                 |
| `entity_kind` | `TEXT NOT NULL`                                                                 |
| `entity_id`   | `TEXT NOT NULL`                                                                 |

### `plugin_create_receipts`

位于插件 schema 分片末尾，按 `(plugin_id, request_id)` 唯一；删除创建结果后保留失效回执，清除插件数据时删除。

| 字段           | SQLite 定义                                                              |
| -------------- | ------------------------------------------------------------------------ |
| `plugin_id`    | `TEXT NOT NULL`                                                          |
| `request_id`   | `TEXT NOT NULL`                                                          |
| `input_hash`   | `TEXT NOT NULL`                                                          |
| `entity`       | `TEXT NOT NULL CHECK(entity IN ('todo','event','todo-list','calendar'))` |
| `entity_id`    | `INTEGER NOT NULL`                                                       |
| `created_at`   | `INTEGER NOT NULL`                                                       |
| `operation_id` | `TEXT NOT NULL`                                                          |
| `retired`      | `INTEGER NOT NULL DEFAULT 0`                                             |

索引 `idx_plugin_create_target(entity, entity_id, created_at)` 用于删除结果时将原请求标记失效。

### `content_document_states`

| 字段                  | SQLite 定义                                                                      |
| --------------------- | -------------------------------------------------------------------------------- |
| `content_id`          | `INTEGER PRIMARY KEY REFERENCES content_documents(content_id) ON DELETE CASCADE` |
| `projection_revision` | `TEXT NOT NULL`                                                                  |
| `state_hash`          | `TEXT NOT NULL`                                                                  |
| `state`               | `BLOB NOT NULL`                                                                  |

### `content_document_history_receipts`

| 字段         | SQLite 定义                                                                               |
| ------------ | ----------------------------------------------------------------------------------------- |
| `content_id` | `INTEGER NOT NULL PRIMARY KEY REFERENCES content_documents(content_id) ON DELETE CASCADE` |
| `state_hash` | `TEXT NOT NULL`                                                                           |

### `content_history_resources`

| 字段         | SQLite 定义                                                                           |
| ------------ | ------------------------------------------------------------------------------------- |
| `version_id` | `TEXT NOT NULL PRIMARY KEY REFERENCES content_history_versions(id) ON DELETE CASCADE` |
| `data`       | `TEXT NOT NULL CHECK(json_valid(data))`                                               |

### `resource_blobs`

| 字段       | SQLite 定义                                                                               |
| ---------- | ----------------------------------------------------------------------------------------- |
| `id`       | `TEXT PRIMARY KEY NOT NULL CHECK(length(id)=64)`                                          |
| `manifest` | `TEXT NOT NULL CHECK(json_valid(manifest) AND json_extract(manifest,'$.rootHash') IS id)` |

### `resource_local_files`

| 字段        | SQLite 定义                                                                 |
| ----------- | --------------------------------------------------------------------------- |
| `blob_id`   | `TEXT PRIMARY KEY NOT NULL REFERENCES resource_blobs(id) ON DELETE CASCADE` |
| `file_path` | `TEXT NOT NULL`                                                             |

### `todo_recurrence_projection_state`

| 字段              | SQLite 定义           |
| ----------------- | --------------------- |
| `todo_item_id`    | `INTEGER PRIMARY KEY` |
| `todo_created_at` | `INTEGER NOT NULL`    |
| `recurrence_id`   | `INTEGER`             |

### `replica_state`

| 字段            | SQLite 定义                                  |
| --------------- | -------------------------------------------- |
| `id`            | `TEXT PRIMARY KEY NOT NULL CHECK(id='main')` |
| `source_id`     | `TEXT NOT NULL`                              |
| `epoch`         | `TEXT NOT NULL`                              |
| `profile_hash`  | `TEXT NOT NULL`                              |
| `actor_id`      | `TEXT NOT NULL`                              |
| `next_sequence` | `INTEGER NOT NULL CHECK(next_sequence>=0)`   |
| `lamport`       | `INTEGER NOT NULL CHECK(lamport>=0)`         |
| `revision`      | `INTEGER NOT NULL CHECK(revision>=0)`        |
| `checkpoint`    | `BLOB NOT NULL`                              |
| `materialized`  | `BLOB NOT NULL`                              |

### `replica_identity`

| 字段         | SQLite 定义     |
| ------------ | --------------- |
| `table_name` | `TEXT NOT NULL` |
| `global_key` | `TEXT NOT NULL` |
| `birth`      | `TEXT NOT NULL` |
| `local_key`  | `TEXT NOT NULL` |

### `replica_events`

| 字段          | SQLite 定义                                              |
| ------------- | -------------------------------------------------------- |
| `id`          | `TEXT PRIMARY KEY NOT NULL`                              |
| `actor`       | `TEXT NOT NULL`                                          |
| `sequence`    | `INTEGER NOT NULL CHECK(sequence>0)`                     |
| `lamport`     | `INTEGER NOT NULL CHECK(lamport>0)`                      |
| `payload`     | `BLOB NOT NULL`                                          |
| `equivocated` | `INTEGER NOT NULL DEFAULT 0 CHECK(equivocated IN (0,1))` |

### `replica_inbox`

| 字段          | SQLite 定义                                                                    |
| ------------- | ------------------------------------------------------------------------------ |
| `encoding_id` | `TEXT PRIMARY KEY NOT NULL`                                                    |
| `payload`     | `BLOB NOT NULL`                                                                |
| `event_id`    | `TEXT`                                                                         |
| `status`      | `TEXT NOT NULL CHECK(status IN ('received','known','incompatible','invalid'))` |
| `detail`      | `TEXT`                                                                         |

### `replica_outbox`

| 字段       | SQLite 定义                                                                  |
| ---------- | ---------------------------------------------------------------------------- |
| `event_id` | `TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT` |

### `replica_applications`

| 字段       | SQLite 定义                                                                  |
| ---------- | ---------------------------------------------------------------------------- |
| `event_id` | `TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT` |
| `status`   | `TEXT NOT NULL CHECK(status IN ('applied','waiting','conflict'))`            |
| `detail`   | `TEXT NOT NULL`                                                              |

### `replica_rows`

| 字段           | SQLite 定义                 |
| -------------- | --------------------------- |
| `row_key`      | `TEXT PRIMARY KEY NOT NULL` |
| `table_name`   | `TEXT NOT NULL`             |
| `global_key`   | `TEXT NOT NULL`             |
| `birth`        | `TEXT NOT NULL`             |
| `baseline`     | `BLOB`                      |
| `materialized` | `BLOB`                      |

### `replica_publications`

| 字段       | SQLite 定义                 |
| ---------- | --------------------------- |
| `id`       | `TEXT PRIMARY KEY NOT NULL` |
| `manifest` | `TEXT NOT NULL`             |

### `replica_publication_members`

| 字段             | SQLite 定义                                                            |
| ---------------- | ---------------------------------------------------------------------- |
| `event_id`       | `TEXT PRIMARY KEY NOT NULL`                                            |
| `publication_id` | `TEXT NOT NULL REFERENCES replica_publications(id) ON DELETE RESTRICT` |

### `replica_publication_pending`

| 字段       | SQLite 定义                                                                  |
| ---------- | ---------------------------------------------------------------------------- |
| `event_id` | `TEXT PRIMARY KEY NOT NULL REFERENCES replica_events(id) ON DELETE RESTRICT` |
| `detail`   | `TEXT`                                                                       |

### `replica_publication_links`

| 字段       | SQLite 定义                                                                        |
| ---------- | ---------------------------------------------------------------------------------- |
| `event_id` | `TEXT NOT NULL REFERENCES replica_publication_pending(event_id) ON DELETE CASCADE` |
| `kind`     | `TEXT NOT NULL CHECK(kind IN ('scope','dependency'))`                              |
| `link_key` | `TEXT NOT NULL`                                                                    |

### `replica_publication_disputes`

| 字段       | SQLite 定义                 |
| ---------- | --------------------------- |
| `manifest` | `TEXT PRIMARY KEY NOT NULL` |

### `replica_install_context`

| 字段     | SQLite 定义                                        |
| -------- | -------------------------------------------------- |
| `id`     | `TEXT PRIMARY KEY NOT NULL CHECK(id='main')`       |
| `active` | `INTEGER NOT NULL DEFAULT 0 CHECK(active IN(0,1))` |

### `replica_capture_state`

| 字段            | SQLite 定义                                      |
| --------------- | ------------------------------------------------ |
| `id`            | `TEXT PRIMARY KEY NOT NULL CHECK(id='main')`     |
| `configuration` | `TEXT NOT NULL CHECK(json_valid(configuration))` |
| `schema_cookie` | `INTEGER NOT NULL CHECK(schema_cookie>=0)`       |

### `replica_capture_batches`

| 字段             | SQLite 定义                                      |
| ---------------- | ------------------------------------------------ |
| `id`             | `INTEGER PRIMARY KEY AUTOINCREMENT`              |
| `transaction_id` | `TEXT NOT NULL UNIQUE`                           |
| `configuration`  | `TEXT NOT NULL CHECK(json_valid(configuration))` |
| `byte_length`    | `INTEGER NOT NULL CHECK(byte_length>=0)`         |
| `part_count`     | `INTEGER NOT NULL CHECK(part_count>=0)`          |
| `payload_hash`   | `TEXT NOT NULL CHECK(length(payload_hash)=64)`   |

### `replica_capture_parts`

| 字段       | SQLite 定义                                                                 |
| ---------- | --------------------------------------------------------------------------- |
| `batch_id` | `INTEGER NOT NULL REFERENCES replica_capture_batches(id) ON DELETE CASCADE` |
| `part`     | `INTEGER NOT NULL CHECK(part>=0)`                                           |
| `bytes`    | `BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 524288)`                   |
| `sha256`   | `TEXT NOT NULL CHECK(length(sha256)=64)`                                    |

### `content_document_intents`

| 字段         | SQLite 定义                                                                   |
| ------------ | ----------------------------------------------------------------------------- |
| `sequence`   | `INTEGER PRIMARY KEY AUTOINCREMENT`                                           |
| `intent_id`  | `TEXT NOT NULL UNIQUE`                                                        |
| `content_id` | `INTEGER NOT NULL REFERENCES content_documents(content_id) ON DELETE CASCADE` |
| `base_hash`  | `TEXT NOT NULL`                                                               |
| `kind`       | `TEXT NOT NULL`                                                               |
| `payload`    | `TEXT NOT NULL`                                                               |

### `content_document_cache_receipts`

| 字段             | SQLite 定义                                                                   |
| ---------------- | ----------------------------------------------------------------------------- |
| `content_id`     | `INTEGER NOT NULL REFERENCES content_documents(content_id) ON DELETE CASCADE` |
| `cache_id`       | `TEXT NOT NULL`                                                               |
| `cache_revision` | `TEXT NOT NULL`                                                               |
| `state_hash`     | `TEXT NOT NULL`                                                               |

### `recovery_records`

| 字段           | SQLite 定义                             |
| -------------- | --------------------------------------- |
| `id`           | `TEXT PRIMARY KEY NOT NULL`             |
| `source_id`    | `TEXT NOT NULL`                         |
| `component_id` | `TEXT NOT NULL`                         |
| `reason_code`  | `TEXT NOT NULL`                         |
| `table_name`   | `TEXT NOT NULL`                         |
| `byte_length`  | `INTEGER NOT NULL CHECK(byte_length>0)` |
| `part_count`   | `INTEGER NOT NULL CHECK(part_count>0)`  |

### `recovery_record_parts`

| 字段         | SQLite 定义                                                        |
| ------------ | ------------------------------------------------------------------ |
| `record_id`  | `TEXT NOT NULL REFERENCES recovery_records(id) ON DELETE RESTRICT` |
| `part_index` | `INTEGER NOT NULL CHECK(part_index>=0)`                            |
| `data`       | `BLOB NOT NULL`                                                    |

### `calendar_event_records`

| 字段                | SQLite 定义                         |
| ------------------- | ----------------------------------- |
| `id`                | `INTEGER PRIMARY KEY AUTOINCREMENT` |
| `create_time`       | `INTEGER NOT NULL`                  |
| `update_time`       | `INTEGER NOT NULL`                  |
| `calendar_id`       | `INTEGER NOT NULL`                  |
| `title`             | `TEXT NOT NULL`                     |
| `detail_content_id` | `INTEGER DEFAULT 0`                 |
| `start_date`        | `INTEGER NOT NULL`                  |
| `end_date`          | `INTEGER`                           |
| `start_time`        | `INTEGER`                           |
| `end_time`          | `INTEGER`                           |
| `color`             | `TEXT`                              |
| `all_day`           | `INTEGER DEFAULT 0`                 |
| `todo_item_id`      | `INTEGER`                           |
| `start_utc_ms`      | `INTEGER`                           |
| `end_utc_ms`        | `INTEGER`                           |
| `start_time_zone`   | `TEXT`                              |
| `end_time_zone`     | `TEXT`                              |
| `location`          | `TEXT`                              |

### `calendar_event_origins`

| 字段                | SQLite 定义                                                          |
| ------------------- | -------------------------------------------------------------------- |
| `calendar_event_id` | `INTEGER PRIMARY KEY NOT NULL`                                       |
| `kind`              | `TEXT NOT NULL CHECK(kind IN ('manual','todo','pomodoro','legacy'))` |

### `operation_recovery`

| 字段             | SQLite 定义                                                                    |
| ---------------- | ------------------------------------------------------------------------------ |
| `record_id`      | `TEXT PRIMARY KEY NOT NULL REFERENCES recovery_records(id) ON DELETE RESTRICT` |
| `operation_time` | `INTEGER`                                                                      |
| `subject`        | `TEXT NOT NULL`                                                                |

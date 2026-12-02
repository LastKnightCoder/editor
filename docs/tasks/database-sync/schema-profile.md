# 主库复制范围与一次性整理草案

阅读入口：[任务总览](README.md)。本清单基于通用复制实现前的 113 张非系统表，并补入主库正文协同检查点；不包含视图、索引、虚拟索引、独立本机日志库和外部文件。当前主库共 146 张表，新增的复制元数据（含本机原生捕获配置／批次／分片）、本机正文意图／缓存确认、周期投影回执及日程来源回执不属于用户事实；`recovery_records`／`recovery_record_parts` 原始恢复材料参与复制，原编号只作来源证据，`operation_recovery` 保存原始活动包的时间及统计主体。资源清单 `resource_blobs` 参与复制，本机就绪路径 `resource_local_files` 留本机，资源字节仍是独立文件。用户日程的规范记录另存于 `calendar_event_records`，其正式权威切换保持 pending。定义见 [复制架构](/docs/architecture/database-replication.md) 与 [正文存储](/docs/architecture/content-storage.md#标题与冷写意图)。模拟始终使用隔离副本，原资料库未写入。

这是覆盖全部表名的方案盘点，不是已经可编译的完整字段 profile。B2 仍需把每列、UNIQUE、CHECK、JSON／多态引用、触发器和所有实际生产者落实为同源声明与迁移；未核验项必须阻止正式启用，不能因为表在文档里出现就当作接线完成。

代码声明已开始落在对应 SQL 旁的 `.replication.ts`，由 schema 构建自动收集。待办／日历首批声明覆盖目录、父子树、正文引用、重复规则、完成槽位、历史分段／例外、日历时间与提醒多态拥有者；系统目录采用可选槽位，未统一的旧周期身份、投影权威及全部生产者保持 pending。表级盘点不等于全库接线完成，实际审计保存在 `output/replica-business/main-policy-readiness.json`，启用门禁拒绝不完整清单。新增未分类表、声明对应表消失与空扫描的行为验证通过，不能把门禁本身当作同步功能已完成。

当前审计为146张表全部已有范围声明或明确阻塞原因，未分类和missing为零，91条pending。历史退役标记采用只追加声明，窗口、弱引用和原件保护已有验证，物理回收与旧日志接管继续pending。master 新增的音频来源、音频笔记和导入来源已进入相邻声明；来源资源、隐式属性及生命周期仍显式阻塞。漫步足迹／牌堆已声明类型化目标、并发计数、单调时间／屏蔽与完整快照；数据库列表已声明表持有和共享编号域，助理保留引用明确留本机，操作历史仍等待载荷／执行权分型。这里的表名盘点完成不等于字段、生产者及全库产品接管完成。插件隐式引用、学习来源资源与内联富文本、闪卡旧排期起点、正文任务旧来源、规范日程权威、原始活动发布水位、全部拥有者／生产者和旧日志迁移继续有pending；启用门禁保持关闭，不能用pending数下降或表名覆盖率代替真实业务完成。实际逐项依据保存在同一审计输出，不在本文复制第二份阻塞清单。

## 范围标记

| 标记 | 含义                                                               |
| ---- | ------------------------------------------------------------------ |
| F    | 用户事实，参与复制；可含通用标量、集合、引用、不可变事件等类型     |
| C    | 协同权威状态，使用共用协同 codec；其物理投影不重复参与竞争         |
| P    | 可由保留事实确定重建的投影；不复制两端最终数值                     |
| L    | 本机／运行时／安全状态，留在设备上；保留现有数据，不因不复制而删除 |
| M    | 一张表中混合多类字段，或存量需拆出权威与本机部分；逐字段处理       |

不按 `config`、`meta`、`cache` 字样盲目分类。AI 产物、历史快照、随机抽取结果可能无法从现状重建，不能当作缓存。下表中的特殊处理是待实施要求。

## 逐表清单

| 表                                     | 范围 | 复制事实或一次性整理重点                                                                                                               |
| -------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `articles`                             | F    | 稳定行身份；正文引用；标签／链接类型；保留软删除语义                                                                                   |
| `calendar`                             | F    | 正文槽位、分组引用与排序；用户可见／归档／置顶状态保留                                                                                 |
| `calendar_event`                       | P    | 目标为规范日程事实的读取投影，待办窗口标记只在本机生成；默认主库声明在正式切换前仍 pending                                             |
| `calendar_group`                       | F    | 父引用与排序；系统组用声明的逻辑键，不能两端各造一组                                                                                   |
| `cards`                                | F    | 稳定行身份、正文引用、标签和置顶                                                                                                       |
| `chat_group`                           | F    | 父引用、名称与用户排序                                                                                                                 |
| `chat_session`                         | M    | 会话身份／标题／分组／归档为事实；消息在外部文件；session_file、cwd 解析成本机定位，message_count 从消息派生                           |
| `collaboration_bindings`               | M    | 外部共享文档绑定可保留；正文引用映射；凭据／本机连接不复制，不能创建第二权威                                                           |
| `compose_boards`                       | F    | 正文／页面引用、用户意图与 dismissed 状态                                                                                              |
| `content_ai_insights`                  | F    | 保存 AI 产物；源摘要／结果／模型／版本组成一致记录，不按本机缓存丢弃                                                                   |
| `content_ai_meta`                      | F    | 保存已生成 meta 与模型／摘要对应关系，不能误认为一定可重建                                                                             |
| `content_contract_definitions`         | M    | 完整协同状态内字典可重建；旧字典可能是唯一材料，基线准备前保留并阻止投影接管，摘要冲突仍拒绝                                           |
| `content_document_block_counts`        | P    | 从已接纳正文与契约维护计数规则／投影，不按末次写覆盖                                                                                   |
| `content_document_blocks`              | M    | 已建立权威协同状态后为投影；旧分块可能是唯一当前正文，基线准备前不能直接清理                                                           |
| `content_document_node_blocks`         | P    | 节点到块索引从同源正文重建                                                                                                             |
| `content_document_states`              | C    | 桌面本机完整二进制与对应投影修订已保存；发布仍等待移动冷写、稳定引用与通用协同 codec 装配                                              |
| `content_documents`                    | M    | document_id／协议／契约身份保留；本机 content_id 重映射；投影 revision 与迁移回执按本机职责整理                                        |
| `content_entity_relations`             | P    | 从正文规范引用重建，目标使用稳定身份；不单独合并两份关系投影                                                                           |
| `content_history_versions`             | F    | 既有历史；id 绑定 document_id/version_key，前序及撤销按身份引用，sequence 为本机投影                                                   |
| `content_history_resources`            | F    | 封口版本的原载荷／回放摘要、规范资源依赖及未知旧路径摘要；父版本删除时释放，完整冷写与移动生命周期仍待接管                             |
| `content_document_history_receipts`    | L    | 本机历史已覆盖的检查点水位；不作为跨端事实                                                                                             |
| `content_links`                        | F    | 用户正文关联；补显式 PK，使用全局端点规范化无向边，再转本机端点顺序                                                                    |
| `content_pending_releases`             | L    | 本机延迟释放工作，不把本机待 GC 变成全球用户删除                                                                                       |
| `contents`                             | M    | 创建／更新时间与正文归属保留；content 为投影；count、ref_count 从事实维护；可复制 Yjs 状态另按现有结构补齐                             |
| `daily_notes`                          | F    | 日期逻辑键 + 正文槽位，双端同日首次新建不能成为两篇互不相关文档                                                                        |
| `data_change_log`                      | L    | 本机订阅游标／通知，接收成功后产生自己的变化记录，不复制来源 seq                                                                       |
| `data_change_state`                    | L    | 本机通知清理水位与保留配置，不作共享业务事实                                                                                           |
| `data_table_pending_releases`          | L    | 本机延迟释放；不作为表格全局墓碑                                                                                                       |
| `data_table_queries`                   | M    | 用户查询定义为事实；本机 revision 重新对齐，解析实际引用而非替换 SQL 字符串数字                                                        |
| `data_table_views`                     | F    | 表引用、用户视图、配置与排序；配置中的列／行引用需类型化                                                                               |
| `data_tables`                          | M    | 列／行以共用表格类型合并生命期、单元格和顺序；正文／行详情路径已声明并按稳定身份持有；active_view 留本机、资源／视图及其余目标尚待接管 |
| `database_item`                        | F    | 共用project编号池及data_table_id持有引用已声明；完整内联描述、查询／视图与全部动态表生命周期仍pending                                  |
| `diary_entries`                        | M    | 日期、天气、心情、标签和正文为事实；word_count 派生；日期／类型的逻辑唯一关系需声明                                                    |
| `diary_segments`                       | F    | 日记／正文引用与标签，段落身份跨端稳定                                                                                                 |
| `diary_tag_settings`                   | F    | 用户标签颜色与排序；自然键重命名按语义迁移                                                                                             |
| `doc_task_calendar_link`               | M    | 日程自然身份与正文编号／出生时间引用、task／series快照已声明；规范日程权威与完整系列准备仍pending                                      |
| `doc_task_group_names`                 | F    | 自然名称键和分组／出生复合弱引用已声明；旧孤立目标与全部正文分组token准备仍pending                                                     |
| `doc_task_settings`                    | F    | 正文／task／kind逻辑槽位、允许退役待办及原子回执已声明；转出实体／原文关联稳定来源去重，旧来源与日历副作用仍pending                    |
| `document_history_entries`             | M    | 尚未归档的既有冷写历史必须保全，转入稳定历史链后才确认清理；本机 sequence 不是共享身份                                                 |
| `document_history_payloads`            | M    | 与 entries 配套的真实载荷；完整性确认前不删除，不制造重复历史                                                                          |
| `document_task_identities`             | M    | 当前读取身份留本机，正文task_id随权威结构传播；旧part／task来源及本机地址须先核验保全，不能先清空重建                                  |
| `document_task_projection_errors`      | P    | 本机对当前正文的投影诊断，可重算；不成为全球错误状态                                                                                   |
| `document_task_projection_state`       | L    | 本机扫描水位、ready／epoch；接收后按本机投影进度推进                                                                                   |
| `entity_identities`                    | M    | 同对象可保留并发名称；local_id 按生命期映射，来源删除退役已观察名称；其余实体目标与旧日志转换仍 pending                                |
| `entity_lineage`                       | F    | 类型化来源／目标及关系为逻辑键，端点弱引用、删除不级联；完整旧目标出生证据和全部类型接管仍pending                                      |
| `excerpt`                              | F    | 摘录／备注／锚点／来源和软删除；外部来源键按类型保留                                                                                   |
| `excerpt_provider`                     | F    | 已保存的来源标签元信息，未知来源仍可读，不以本机是否安装扩展丢弃                                                                       |
| `flashcard_decks`                      | F    | 牌组配置与排序、meta整值原子边界已声明，meta完整来源引用仍pending                                                                      |
| `flashcard_references`                 | F    | 闪卡／正文持有引用、类型与标题原子快照已声明，全部拥有者与资源生命周期仍pending                                                        |
| `flashcard_reviews`                    | F    | 稳定评分身份及当时结果原子保存；版本1参与共享排期，旧评分保留；撤销允许删除当前行，原事件留底，旧起点／全部入口仍pending               |
| `flashcards`                           | M    | 题型／题面／解析／答案／难度原子组、标签集合、共同排期起点及暂停为事实；排期／摘要由共享FSRS投影，复杂资源及旧起点准备仍pending        |
| `home_panel_layout`                    | F    | 用户面板顺序与隐藏参与同步，不误当本机布局尺寸                                                                                         |
| `item_reminder`                        | F    | owner 类型化引用 + offset 的成员键，删除后允许按集合规则重新添加                                                                       |
| `knowledge_ai_insights`                | F    | AI 生成产物与来源／成员／模型保留；members／parent／project 引用需声明                                                                 |
| `library_identity`                     | M    | source 与共同基线是共享身份；本机确认进度／恢复分支不能盲目照抄另一设备                                                                |
| `migration_meta`                       | L    | 本机迁移／分配器信息；只由正常迁移维护，不能远端写入序列状态                                                                           |
| `operation`                            | F    | 不可变活动事件，稳定事件键；目标类型与全局引用一同保存，接收不产生第二次活动                                                           |
| `operation_recovery`                   | F    | 原始活动恢复包的引用、可解释时间和统计主体；自动准备及完整包准入已实现，完整主库服务及旧日志转换仍 pending                             |
| `operation_daily_counts`               | P    | 从保留活动重算；远端旧日期到达须失效旧物化水位，按稳定目标身份聚合                                                                     |
| `pdf_annotations`                      | F    | PDF 引用、批注／范围／备注；annotation_payload、area_data 的类型与分组合并规则需明确                                                   |
| `pdf_bookmarks`                        | F    | PDF 引用和用户书签载荷，保留稳定成员身份                                                                                               |
| `pdfs`                                 | M    | 元信息、标签、批注归属与阅读进度保留；托管资源规范引用；本机 file_path 解析不作为跨端文件地址                                          |
| `plugin_create_receipts`               | M    | 全局请求去重身份与实体引用需迁入；运行中阶段留本机，已完成回执保留但不当作新创建重放                                                   |
| `plugin_element_resources`             | F    | 库内保存的是节点资源字段声明，按plugin/type自然身份保留；声明与修订整体更新，不作为插件安装或执行授权                                  |
| `plugin_entities`                      | F    | plugin/kind/key 的逻辑唯一身份；正文槽位与 meta 类型化；未安装插件的实体也保留                                                         |
| `plugin_entity_kinds`                  | F    | 保留用于解释既有插件实体的元信息；安装状态与执行权限另留本机                                                                           |
| `plugin_kv`                            | F    | SDK工作区私有值按plugin/key自然身份复制，值与修订整体更新；不猜JSON内编号，密钥由独立宿主密钥服务保存                                  |
| `plugin_links`                         | F    | 起点／目标是有类型稳定引用，role／data／排序保留；不全局替换数字                                                                       |
| `plugin_operations`                    | M    | 已完成操作与可恢复用户历史保留；payload 的引用／撤销前提需 codec；运行与恢复执行状态不照抄                                             |
| `plugin_records`                       | F    | 宿主不透明记录ID，归属／集合／data／创建及修订作为原子快照，orphaned_time留本机；实际questionId等隐式宿主引用仍pending                 |
| `plugin_ref_grants`                    | L    | 本机授权安全事实，不因收到另一设备数据而授予本机插件额外权限                                                                           |
| `pomodoro_calendar_mapping`            | F    | 历史会话与规范日程的类型化来源事实；读取端不再次生成，完整生命周期及旧日志迁移仍 pending                                               |
| `pomodoro_presets`                     | F    | 用户预设、归档与排序                                                                                                                   |
| `pomodoro_sessions`                    | M    | 已完成会话、暂停与绑定是事实；进行中计时执行权留来源设备，远端不自动启动第二个计时器                                                   |
| `project`                              | F    | 项目与树／表引用、归档／置顶；最近使用对象与时间作为一致进度组，共用 ID 域保持                                                         |
| `project_item`                         | F    | children／parents／projects 是有类型关系与排序，不用整串编号 JSON 相互覆盖；正文／白板等引用分型                                       |
| `publish_history`                      | M    | 保留按发布目标／远端路径归属的账目；不能把另一个目标账目用于本机自动清理，source 引用规范化                                            |
| `publish_selections`                   | F    | 用户发布选择和目标路径规则，content_type/content_id 是类型化引用                                                                       |
| `resource_sync_blacklist`              | F    | 用户资源排除意图，按目标／规范资源键归属；不与本机下载失败状态混淆                                                                     |
| `resource_blobs`                       | F    | 不可变分片清单和内容身份；字节由文件端口传输，原文件名及本机路径不参与身份                                                             |
| `resource_local_files`                 | L    | 本机完整校验后的就绪路径，不作为其他端已就绪的依据                                                                                     |
| `schema_meta`                          | L    | 本机实际结构元信息；通过 app 迁移更新，不由复制包当作 DDL 写入                                                                         |
| `statistic`                            | F    | 历史日统计快照可能无法由今天的数据恢复，保留记录，不当作可清空缓存                                                                     |
| `task_assistant_content_pin`           | L    | 同库出生匹配pin计入正文持有，本机保留不传播；远端删除／完整回收与历史保全接管仍pending                                                 |
| `task_assistant_operation`             | M    | 完整SQLite快照与任务身份、幂等及运行中恢复权须分型，已登记明确pending，不能直接复制整行在对端恢复执行                                  |
| `todo_calendar_mapping`                | F    | 待办／日程关联及 sync_type 为事实，重复日实例键规范化；副作用不能再创建一次                                                            |
| `todo_group`                           | F    | 分组、排序、归档与系统组逻辑身份                                                                                                       |
| `todo_item`                            | F    | 组／父／正文槽位引用；完成与时间原子组；优先级、标签、排序等使用通用类型                                                               |
| `todo_note_link`                       | F    | 待办／正文关系、标题与排序                                                                                                             |
| `todo_occurrence_override`             | F    | 稳定待办生命期／series／日期键；state_json 中引用和耦合字段需声明                                                                      |
| `todo_recurrence`                      | F    | 重复规则原子组、稳定所属待办；不能按字段任意拼接两套规则                                                                               |
| `todo_recurrence_completion`           | F    | recurrence／日期逻辑成员，完成或跳过的合法状态组                                                                                       |
| `todo_recurrence_history`              | F    | 稳定 series 与生效日期的规则历史，保留原始规则和所属待办生命期                                                                         |
| `todo_schedule_occurrence`             | M    | 来源 series／日期与日程的关联；从最终重复规则生成的部分由同源投影处理，不独立双向增生                                                  |
| `transcriptions`                       | M    | 文本、分段、词级时间、语言和模型为事实；源路径规范化；ref_count 派生                                                                   |
| `vibe_learning_project`                | F    | 学习项目共用project编号池，最近时间／类型／稳定对象引用原子更新；内联描述、完整编号域／会话与磁盘材料仍pending                         |
| `vibe_learning_resources`              | M    | 学习项目引用、来源／转录快照原子更新，markdown_path留本机；其余来源JSON与原文件资源化仍pending                                         |
| `video_note_item`                      | F    | 视频笔记／正文引用与标题，稳定条目身份                                                                                                 |
| `video_notes`                          | F    | 元信息、说明、转录、摘要、亮点与洞察均为保存资料；AI 产物不是随意丢弃的缓存                                                            |
| `vl_note`                              | F    | 项目引用、正文持有和笔记类型已声明，完整正文／历史资源和全部生产者仍pending                                                            |
| `vl_quiz_item`                         | F    | 题集引用、题型／题面／解析／答案／难度原子组、标签集合已声明；富文本与data内资源／实体仍pending                                        |
| `vl_quiz_record`                       | F    | 结果与answers原子保存，itemId按弱稳定引用保留已删除题目地址；来源允许删记录，userAnswer复杂载荷仍pending                               |
| `vl_quiz_set`                          | F    | 项目引用、资源列表弱稳定引用与生成提示已声明；资源全部类型和级联删除发布边界仍pending                                                  |
| `walk_daily_decks`                     | F    | 自然日期键、items内弱稳定实体目标已声明，牌堆／游标／更新时间整体裁决；旧出生证据和完整类型／移动读取仍pending                         |
| `walk_visits`                          | F    | 多态弱稳定目标、从零首次贡献计数、最大整数浏览时间与屏蔽已声明，旧目标出生证据及全部实体接管仍pending                                  |
| `web_clip`                             | F    | 正文持有及URL为原子对，标题可独立更新；完整网页拥有者与删除时正文释放仍pending                                                         |
| `web_link`                             | F    | 用户链接与来源类型                                                                                                                     |
| `web_note`                             | F    | 项目条目／正文引用与用户笔记                                                                                                           |
| `web_page`                             | F    | URL 自然身份、原始／自定义标题等保存元信息                                                                                             |
| `web_view_preference`                  | F    | 用户偏好的正文引用参与同步；与本机窗口尺寸区别处理                                                                                     |
| `weread_config`                        | L    | 已退役来源的配置原样保留，未知凭据不外传；本任务不借机删表                                                                             |
| `weread_notebook`                      | F    | 已退役业务的历史用户资料保留并可搬运；不要求恢复后台采集任务                                                                           |
| `white_board_content_pending_releases` | L    | 本机白板内容释放队列，不等于全局用户删除                                                                                               |
| `white_board_contents`                 | M    | 权威图形状态迁入／对应现有白板协同文档；data/name/img 等投影与本机缓存分开；ref_count 派生                                             |
| `white_boards`                         | M    | 用户外层标签等事实保留；title／snapshot／页列表与 Yjs 内权威字段统一，不能两套竞争                                                     |
| `whiteboard_document_pages`            | P    | 从已接纳白板状态重建页面关系、可见性和顺序，保留稳定 page 身份                                                                         |
| `whiteboard_documents`                 | C    | 保留共同 baseline／epoch／creation 与 Yjs state／contracts；board_id 本机映射，revision／snapshot 按职责维护                           |
| `whiteboard_entity_relations`          | P    | 从白板规范实体引用重建，校验目标存在，不猜本机编号                                                                                     |
| `workspace_preferences`                | F    | 用户工作区偏好同步；现有关闭功能集合与引导状态按各自通用语义处理，不整体视为设备配置                                                   |

## 一次性整理的重点

### 身份与引用

现有整数主键保留本机地址，全局身份按 [存储契约](storage-contract.md) 处理。所有真实外键外，还要补齐以下常见位置：

- `operation`、`item_reminder`、`plugin_links` 等判别类型 + 对象编号。
- 项目树 children／parents／projects、学习资源列表、AI members 等 JSON 集合。
- 正文／白板／表格内部引用，以及撤销材料、活动载荷与外部 SDK 不透明引用。
- 日历系统组、插件逻辑 key、日期文档等自然逻辑唯一对象，不能因为物理 PK 不同而复制两份。

真实外键缺失不代表没有引用。声明与迁移先在临时旧库样本验证，再通过正常 app 升级应用；旧数据无法证明含义时保留并报告，不全局替数字或默默跳过。

### 事实、派生与运行状态

分离不是删除。派生表在转换前必须有完整事实来源；没有就先保留，不用“理论可计算”作数据丢失理由。`statistic`、`walk_daily_decks`、AI 生成结果、转录与用户历史尤需保留。

已完成的用户操作历史可以复制；正在执行的助理任务、计时器、撤销租约、阶段回执不应让远端自动继续执行。收到一个待办完成记录也不应重新调用一次“完成待办”的业务命令。数据安装与动作执行分开，避免重复提醒、发布或 AI 任务。

投影包括计数与统计算法的稳定身份口径。`operation_daily_counts` 已保存当地日期区间与时区，来源触发器和显式接收投影在同事务失效受影响日期，读取先按类型与本机目标地址去重，NULL 独立。稳定活动目标和历史生命期仍需接管，不能把当前数字地址当作共享身份，也不复制某台设备的最终 count；当前事实与门禁见 [复制架构](/docs/architecture/database-replication.md#元数据)。

### 插件自有数据

同步提供方与业务插件不是同一个角色。提供方永远只传字节；业务插件使用宿主现有的持久数据能力。普通标量／文档／引用使用标准 SDK 类型后直接获得同步。

任意 JSON 里偷藏的本机路径、密钥和编号无法自动推断。存量 SDK 存储需要一次性明确 workspace／device／secret 范围和引用 codec；这是存储契约，不是为每个业务插件增加一个云同步适配器。未安装业务插件的数据仍保留，远端数据也不会替代本机执行授权。

### 删除与清理

用户删除产生稳定墓碑，设备缓存清理、孤儿扫描、引用归零与待释放队列不是同一件事。一个设备看不到所有远端持有者，不能把本机 `ref_count=0` 直接广播为全局删除。第一版保留规范内容、历史与未确认事件，先证明所有权和恢复，再设计全局 GC。

## 旧库额外列的准入缺口

实际资料的 `pomodoro_presets` 仍有 `rounds`、`break_min`、`long_break_min`、`auto_advance`，`pomodoro_sessions` 仍有 `cycle_id`、`cycle_round`。当前两端与共享 schema 已无对应循环生产者，旧材料仍属于用户资料，普通开库继续保留它们。显式复制准备现已提供两端端口，把完整原行、SQL 定义、类型与字节存入既有恢复记录；原件可经通用协议在新端还原，普通表随后与新库结构一致。

每页最多 64 行，进度绑定来源、原表定义和耐久写入水位；重开沿原凭据继续，退役值或行身份变化、新增／删除使旧扫描重新开始。普通名称、时长等当前事实继续正常写入，不阻断旧字段保全。最后一页的原件保全、分片核验与已知退役列退出同事务提交，索引或触发器不允许调整时整体回滚。未知列继续保留，已有复制日志要求显式迁移，移动端入口同时核对资料库名与代次。实际 40 个预设和 223 个会话的字节、类型、历史地址已在桌面／Rust 准备后逐字段恢复，并随初始检查点到达新端；这只解决已知六列的准入，完整 profile、自动准备调度与其他未知材料仍待装配。

## 覆盖与迁移验收

1. 从实际 schema 重新枚举，检查扫描非空、表名逐一且无重复；生产 profile 还需覆盖每列、触发器与非默认约束。
2. 每项 F／C／M 都能解释权威来源、身份、引用、合并、删除与升级；P 有重建样本，L 有不复制的具体原因。
3. 在带真实旧数据的临时库迁移，比较迁移前后可见资料、稳定引用、历史与保留材料；不是只比较行数。
4. 双端不同本机编号交换后，引用、排序与统计语义一致；不存在凭编号恰好存在就串绑另一对象。
5. 按 [数据库手册](/docs/guides/db-change-manual.md) 更新 schema 版本、保数据迁移、两端常量与 AI schema 文档并执行 build／check／prepare。

独立日志库、索引、资源与 AI 会话文件的范围另见 [正文、白板与文件](documents.md)。本清单不把主库外的数据排除出最终产品目标。

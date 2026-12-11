# 今日页与业务域数据

本篇记录功能域的数据来源、写入归属与跨域一致性。语言和显示边界见 [国际化](/docs/architecture/i18n.md)，页面与组件职责见 [桌面总览](./overview.md)。

## 业务域数据

### Notebook 资料索引与升级

资料正文保存在所属资料库的 Markdown 文件中，每个 Notebook 的本机索引库保存全文/向量块、大纲、资料名片与资源索引版本。完整重建在同一事务中替换索引并推进版本；删除资源索引同步清理版本与名片。存量章节路径能与大纲对应时补记当前索引版本，其余未标记资料仍需显式重建。

升级由主进程按资料库与项目保存最近批次，索引和名片阶段分别记录排队、运行及终态；提交响应携带批次快照，后续状态变化通过 `vibe-learning-upgrade-status-change` 通知全部窗口刷新。停止只取消该批次尚未开始的阶段，运行任务继续收尾，普通导入与其他批次不受影响。前端查询按作用域与请求顺序隔离，状态刷新不重置正在编辑的升级配置。

仅补名片时先取得大纲快照，读取正文后复核文件指纹、原主库连接、资源归属和批次有效性，再以 CAS 写大纲；冲突仅在同内容已持久化时继续。名片写入校验内容 hash，过期或已删除资源的迟到结果不能创建索引库或写回名片。

### Notebook 阅读与跨资料检索

资料阅读器与独立 Markdown 窗口共用 `components/MarkdownViewport` 的块级虚拟视口，只读资料不创建 Yjs 文档与回写订阅。阅读请求按资料归属读取至多 400 万字符，再由独立内容执行进程按内容插件快照解析正文与位置映射；切换资料或离开阅读器时取消旧请求。主窗口只做轻量内容准备和挂载，全文查找、引用定位与划词引用均基于完整模型；引用坐标超出已加载源码时不借用文末邻近映射。

阅读区与资料树消费索引库已有的名片，音视频目录消费大纲中的时间坐标；文档目录与正文位置映射联动。导读卡默认展开并记忆折叠偏好，缺失名片时提供补齐入口。名片与目录查询按资料库、项目和资源身份隔离。

`NotebookSearchDialog` 复用主进程的精确 `grep` 与语义混合检索，只查询当前 Notebook 已就绪的资料。默认跟随勾选范围，空勾选回落全部已就绪资料并提示；精确命中使用扁平列表，保留章节路径、摘录与定位坐标。请求和结果按来源作用域隔离，切换范围或资料库后丢弃旧响应；点击命中进入同一引用定位流程。

阅读摘录由 `stage/readingExcerpt.ts` 追加为引用块和 `:vlref` 出处，默认写入本项目的「阅读摘录」笔记；用户可选择已有笔记或新建，并按资料库与项目记忆上次目标。写入命令绑定原库，通过统一正文写入服务追加，不以页面缓存覆盖整篇笔记。

### Notebook 产物引用与回答保存

资料引用以 `VLCitationTarget` 保存资料库、项目、资源与行号/字符范围/时间坐标。生成任务与回答保存按来源范围校验引用，只补齐缺失身份，拒绝显式跨来源引用；流式与最终正文使用同一校验规则，最终落库等待在途流式写入完成。

文档正文以行内 void 节点 `vl-citation` 承载引用，Markdown 指令与节点之间保留标签、摘要及定位属性；纯文本、HTML、PDF 和 EPUB 输出使用来源标签。正文角标与闪卡背面的出处共用 `services/vlCitationNavigation.ts`，校验当前资料库后发送带序号的 Notebook 打开请求并导航。Notebook 加载完成后复核项目和资源，消费请求再定位；项目内跨资料跳转保留返回原阅读位置的回执。

报告持久化 HTML 源码，预览独立转换普通文本节点并注入当前主题与点击桥接；代码、样式、属性及外来命名空间不参与转换。Electron 通过 webview 控制台消息、Web 通过 iframe 消息进入宿主，宿主校验消息来源、当前资料库/项目与资源。报告编辑保留原稿已验证的定位，新增定位仍受本轮资料范围约束；下载 HTML 只保留静态来源标签，预览脚本不回写源码。

Notebook 对话通过助手动作扩展位保存回答，只提取正文块并保留合法资料引用，不包含思考或工具调用。保存命令绑定原资料库，创建正文与笔记后由 Notebook 刷新产物列表并打开新笔记；其他对话不接入此保存动作。

### 学习测验的数据与作答会话

- `features/vibe-learning/quizQueries.ts` 查询测验集、题目、历史和最高分；键包含数据库及项目/测验身份，命令绑定原库。最高分走主进程 `vl-quiz:best-scores` 聚合，完整历史仅在记录浮层打开时读取，不再逐测验预取全部记录。
- `quizSession.ts` 的控制器由每个 QuizTestModal 的 `useQuizSession` 独立创建；持有开始时的项目、测验及题目快照，答案和游标不持久化。重复完成复用同一在途请求，提交期间冻结作答/导航，失败保留答案可重试；取消、重开及切库后的旧结果不能完成新会话。Activity 停驻不清空当前作答。
- 题目 JSON 的可选 `citations` 保存结构化原文依据，解析正文里的重复指令合并到该字段，不增加数据库字段。解析与复盘复用题目快照；问 AI 携带实际作答，问答题的待自评答案不提前写入成绩。
- 定位原文或问 AI 时隐藏测验弹窗并显示恢复条，组件继续持有作答及结果会话；查询刷新不重置快照。确认测验集删除、结束挂起或所属资料库/项目身份变化时清理会话，恢复操作不能重启已删除的测验。
- 题目/名称编辑与删除成功才更新/失效原库缓存，null/false 结果视为失败；错误表单和确认框留在原地。成绩提交由主进程校验测验仍存在且归属项目一致，已删除测验不能继续写入生成题目或成绩。
- 数据库 IPC 提交后以 `vl-quiz:changed` 携带库名通知全部窗口；与日程复用 `database-notifications.ts` 底盘。后台 runner 保持离页生成与原库写入，只失效原库查询，不再拉取全局测验列表或设置选中测验。笔记等其他任务的状态协议保留。

测验单题与错题批量导入复用 `flashcard:import-quiz`。转换保留题型、题干、补充说明、答案、解析、标签、难度与引用，补齐引用缺失的资料库、项目及资料名，并将源题 ID 写入 `data.sourceQuizItemId`。主进程在同一事务中选择或新建目标卡组、按「卡组 + 源题 ID」去重并创建闪卡；同一题可分别加入不同卡组，同批重复和重复提交均跳过已导入题目。导入后的出处展示与导航由闪卡复习页消费同一引用契约。

### 日程数据、偏好与变更通知

- `features/schedule/queries.ts` 承载日历/分组目录、日期窗口事件、单条定位、备注和待办来源状态；查询键包含数据库名，事件键另含完整月网格/周/日范围及排序后的可见日历 ID。全部隐藏时不发送空筛选查询。SearchPalette 复用目录及创建 mutation，不依赖日程 store。
- 命令通过 `bindDatabaseCommands` 绑定原库；切库后的旧闭包拒绝新写入，在途响应只回写和失效原库。日历显隐只有数据库 visible 字段一个事实源；写入失败不更新缓存、不关闭表单。备注加载失败禁止保存并允许重试，迟到备注不覆盖已输入的标题。
- 数据库 IPC 事务提交后以 `schedule:changed` 携带库名通知全部窗口，覆盖日历直接写入、待办同步及番茄历史修改；番茄结束直接写表时补同一通知。只失效对应库的目录、事件与来源查询，编辑中的备注快照不随通知重载；聚焦和 Activity 恢复仍刷新查询。合并数量通过主进程 COUNT 聚合，不拉取全部日程。
- `uiStore.ts` 只管理日期、视图、分区展开、当日面板、节假日角标偏好（`showHolidayBadges: boolean | null`，`null` 按语言默认中文开、英文关）、草稿和合并会话。偏好存入 tau-schedule-preferences，旧 calendar-store 的合法偏好先迁移再删除；不迁移数据库 ID 或记录。切库清除草稿、速览和合并选择，保活切页保留会话。useCalendarStore 与旧 useCalendarEvents 包装已删除；历史表升级和当前日历命令保留。
- 法定节假日角标与重复跳过：桌面主进程 `holiday-service` 与移动端 `calendar_holidays.rs` 复用 30 天本地缓存，分别通过 `calendar:get-holidays-by-year` / `calendar_get_holidays_by_year` 提供 `YYYY-MM-DD → "off" | "work"`（断网降级为空表）。重复日程 `calendar_event_recurrence.exclude_holidays` 在共享 `calendarOccurrencesInRange`（`holidayBehavior: "skip"`）与移动端 `calendar_recurrence.rs` 中遵循**跳过**语义（不顺延堆积，且 `weekdays` 规则将调休补班日纳入工作日），与周期待办的顺延语义解耦。
- 域外取日程：`useCalendarEvents` 依赖日程页 uiStore，域外不得使用；取某天日程用 `useEventsOfDay(day)`，日历角色用 `useCalendarRoles`（都不碰 uiStore，随 `schedule:changed` 失效）。

### 番茄循环、提示音与跨域启动

- 主进程保存计时和背景音状态，只向一个已就绪的主窗口或辅助窗口发送播放指令。播放窗口关闭或重载时，另一个已就绪的窗口按声音的累计播放时长接手。没有可接手的窗口时，只要有会话在进行（或刚响过提示音的 6 秒内）就保留无界面的音频 WebContentsView，会话结束后释放。
- 循环：倒计时预设的 `rounds / break_min / long_break_min / auto_advance` 决定节奏，`rounds = 1` 即单次番茄，正计时恒为 1。开始时主进程固定一份预设快照，活动会话带 `cycle`（组 id、轮次、阶段、可选 `waiting`），每进入一个阶段重置计时字段。阶段推进是纯函数 `packages/shared/pomodoro-cycle.ts`（手机端 Rust 同口径）：专注 → 休息 → … → 最后一轮专注 → 长休息（为 0 则直接收组）。`auto_advance = 0` 时到点停在 `waiting`，经 `pomodoro:advance` 继续；`pomodoro:skip-break` 在休息或待休息时开始下一轮，长休息跳过即收组。
- 记账：每个专注阶段到点落一条 `pomodoro_sessions`，带 `cycle_id / cycle_round`；休息不落库。专注中「结束」按单次规则（不足 5 分钟丢弃）后收组，休息或等待中「结束」直接收组。落库失败即收组，不在缺记录时继续循环。整组完成只发一条完成回报，渲染端 `timerStore` 按阶段变化累计本组轮数与时长。
- 提示音：声型与音量是本机偏好（`userData/pomodoro-cue.json`，`services/pomodoro-cue-preferences.ts`），不进资料库。主进程到点时把带自增 `seq` 的提示随播放状态下发，播放页按 `seq` 去重，用 Web Audio 合成（`packages/shared/pomodoro-cue-sounds.ts`，手机端共用），响时背景音渐变压低再恢复。专注结束两下、休息结束一下、整组或单次完成三下。阶段通知固定 id `pomodoro-cycle`，按钮在主进程执行，下一阶段开始或跳过时撤销。

- 会话可选绑定一条日历事件或一条待办：`pomodoro_sessions.bound_event_id / bound_todo_id / bound_title`。主进程 `PomodoroSessionTable.resolveBinding` 解析（待办来源事件反查待办），结束时 `refreshBinding` 取最新标题，对象已删则用快照。番茄写日历的标题只经 `pomodoroEventTitle`（结束写入与改时长重建同一规则）。
- 读取绑定须容忍悬空 id：移动端编辑待办会删除重建其日历事件。按待办聚合用 `bound_todo_id`（`pomodoro:summary-by-todo`）。
- 跨域启动（日程事件抽屉、待办抽屉）用 `features/pomodoro/components/FocusStartButton`：只经命令层 `startPomodoroSession({ presetId, target })` / `updatePomodoroBinding` 与共享 hook `useActivePomodoro`，不 import 番茄 timerStore；每次须选预设，主进程不自动挑。番茄页「专注于…」的选择是页面会话态，任何开始入口都带上。
- 日程渲染：`ledger.ts` 的 `absorbFocus` 把专注完整落在绑定事件内的番茄收进该事件画专注条（不设容差，超出即独立成块），绑定由 `usePomodoroBindings` 经 `pomodoro_calendar_mapping` 查得。

### 待办安排与日程编辑

- 任务型日程 = 用户日历里 `calendar_event.todo_item_id` 非空的事件，只经 `calendar-event:create-for-todo`（拖入）、`todo:create-with-schedule`（快速添加写了时段、日程新建弹窗选「待办」）或 `todo:convert-event`（普通日程转为待办）产生；`todo:unlink-schedule` 清空该列变回普通日程；`calendar-event:update` 整行更新**不改**该列。识别一律看 `todoItemId`，不按日历名；系统待办日历只剩截止 / 周期（标记）。
- 日程转为待办在主进程一个事务内完成：备注正文改挂到新待办描述（只换归属，不增减引用）、保留原有提醒、时区列清空并按本机墙上时间落回。新建待办安排与初始日程提醒在同一事务提交。转换与新建安排返回原连接内的短期撤销凭据，恢复字段只留在主进程；撤销校验待办、正文及关联状态未变化，新建撤销明确删除本次安排，不套用普通删除的历史保留策略。系统 / 归档日历、已关联独立或文档待办、跨天或无法按本机墙上时间表达的日程不可转换，可转换原因由主进程统一查询。
- 待办安排只接受单日时段，表单不得静默截断结束日期。转换、撤销和解除关联的回包核对原库连接，只更新仍对应的抽屉请求，并经过未保存守卫；旧表单携带的待办关联身份与当前记录不符时拒绝整行更新。
- 安排概况用 `useTodoSchedules(ids)`（schedule 域查询，随 `schedule:changed` 失效；待安排面板与待办详情共用），不要为此全量拉事件。
- 可编辑判定统一 `eventTone.ts` 的 `isEditableEvent`（非系统分组日历），表单、右键菜单（`EventContextMenu`，惰性挂载业务 hooks）、月视图日程条拖拽改期（自定义 MIME `application/x-tau-calendar-event`，与待办拖入互斥共存）及周视图双端拖拽（`hooks/useEventDrag` 支持 `"move" | "resize-start" | "resize-end"`）共用。周视图拖动手势走 pointer + 指针捕获，阈值内仍是点击（`consumeClick` 判别）；进行中按 Esc 在 capture 阶段取消并消费，属于手势局部消费，不进 `useOverlayDismiss`。
- `EventDrawer` 对单次可编辑日程启用 `useEventForm({ autoSave: true })` 串行静默自动保存（离散属性即时、文本 600ms 防抖或失焦落库，关闭/切换时刷盘，仅失败或校验非法时拦截）；重复日程保持显式保存与三作用域确认（`RecurrenceScopeDialog`）。
- 桌面待办页与日程页的单键快捷键统一经 `features/shortcuts/usePageShortcuts.ts`（守卫栈顶页面、输入态与模态/菜单浮层）接入并在 `shortcuts/registry.ts` 登记；全局快录窗 `QuickTodoWindow` 支持连续录入与 `Shift+Enter` 临时保活，并通过 `quick-todo:resize` 随联想/点选浮层动态调整窗口高度。
- 删除日程走 `pendingDeleteStore`：隐藏 + Toast 撤销，到时或 ScheduleView 卸载才落库；过滤在 `useCalendarEvents` 里统一做。不得改回「先删再重建」（删除会连带备注 content）。
- 待办详情通过 `todo:update-item-type` 在一次数据库命令事务中切换类型并同步日历。切入周期时按任务 ID 复用已有规则，缺失时创建每日规则；切出周期时保留规则和打卡。
- 日程侧勾选完成待办后必须 `emitTodoMutation`，否则待办快照（待办页、待安排面板）不刷新。
- 待办完成与批量整理返回按动作区分的撤销快照；条目完成状态和周期实例状态可同时保存。恢复时先在同一事务校验整批写后指纹，再仅恢复本动作修改的字段；跨项目移动还校验子树位置及原项目、父项身份，已删除条目不复活。前端相交条目的写入串行提交，无关条目可并行，乐观回滚以此前已提交状态为基线，等待期间切库的旧操作失效。

### 提醒

- 截止任务与独立日程按去重后的偏移量列表保存提醒，预设、文案与拆合口径在 `@tau/shared/reminders`（移动端共用）。存储：待办首个提醒仍在 `todo_item.remind_before`（AI 工具、插件等只认单值的写入方照旧读写），其余在 `item_reminder`；日程全部在 `item_reminder`，全天日程以当地自然日为基准（「当天 9:00」是负 offset），偏移按自然日与墙上钟点解释，跨 DST 保持当地时刻；跳时中不存在的钟点跳过，重复钟点取较早一次，全天零点偏移取当天首个有效时刻。改首个提醒的单值写入会经触发器清掉追加提醒，删待办 / 日程同样清理。
- 提醒列表由 `tables/item-reminder.ts` 统一写入，先写 `remind_before` 再写追加提醒；待办交互编辑同时校验原提醒列表、条目身份、类型与截止基准。切换类型、清空日期或改变日期与定时口径时清理继承的提醒，同次明确提供且适用于新基准的提醒保留。截止提醒使用 `components/ReminderMenu`，周期钟点使用 `components/TaskRemindersPopover`；待办列表快照经 `extraReminders` 带出追加提醒，展示用 `todoReminders(entry)` 合并。
- 主进程 `todo-reminder` 每分钟扫描截止任务（含追加提醒）、周期与文档待办、用户日历日程（含未完成待办的时间块安排，排除系统日历；关联待办完成或归档后自动停响）；通知正文由 `reminderBody` 生成，只写了日期（00:00）的截止任务、周期实例与只写了日期的文档待办按全天（「今天到期」），没有截止时间的写「待办提醒」。通知「查看」带 `reveal`，并向主窗口发 `reminder:open`，由壳层 `useReminderOpen` 打开待办页（`selectedId`）或日程页（`eventId`）。

### 文档待办

正文勾选项是事实源，`doc_tasks` 和属性索引是可重建投影。独立待办存主库；正文待办通过内容层节点补丁写回原文，工具不创建隐藏的 todo_item 代替正文任务。任务提醒、周期、完成实例和归档随正文保存，单次实例按原始日期识别，改期只改变安排日期。

任务身份为列表扩展提供的 `taskId`，不能用协作 `collabId` 替代。内容来源经 `ITaskIdSource` 接管身份补齐，预览不补 ID；副本重新分配任务身份并清理原实例历史。定位以来源实体和 taskId 查找，找不到目标时安全退回正文入口。

`doc-tasks` 后台模块订阅正文写入总线并在连库时对账，变化按库广播。抽取器解析完整项目名与绝对日期；首次相对日期有稳定正文锚点，索引重建不改变日期。项目旧名、归属保护和曾用名保存在主库，改词后重新解析，改名失败保留重试。

属性和段落写回统一经 `ContentTable.patchNodes`，有会话时在原 Y.Doc 上修改，保留叶子格式、行内结构、并发输入和撤销；无会话时原子更新存储并通知消费者。段落编辑在完整语义范围内计算最小修改，不整篇覆盖。只读、冻结和共享权限按内容层守卫执行。

收集开关、转为独立待办的状态与项目曾用名存主库，不进入可重建索引。转出按当前正文幂等登记，复用已转出子项；批量工具逐项返回成功和失败，不承诺跨正文与主库的全局回滚。持久化撤销校验后续修改及原位置，不重放整篇旧快照。

命令固定发起库，IPC 等待前后核对窗口、连接和请求修订；切库或停驻后的旧回调不复活。索引调度按库合并，未完成或失败的正文不能登记为对账完成。来源查询使用轻表并保留日记片段身份。

### 闪卡数据与制卡

双端调度配置存于 `workspace_preferences` 的 `flashcards.schedule` 与卡组 `meta.schedule`，学习步和遗忘次数存于卡片 `data.srs`。内容编辑保留库内的调度状态；暂停时在 `srs.suspendedStatus` 保存原状态并生成唯一 `srs.suspensionToken`；恢复请求携带该凭据，后端在事务内核验当前暂停身份后采用原状态，拒绝过期操作；重置时生成唯一 `srs.resetToken`，撤销在事务内核验该凭据及未学习状态，评分后凭据失效。富文本答案和解析存于 `answerRich` / `explanationRich`，并按节点内容规则双写纯文本；非文本节点不按空字符串清除。

新评分的 `flashcard_reviews.notes` 保存 `{ type: "tau.flashcard-review", usage: "new" | "review" | "learning", notes: string | null }`，原备注放在内层 `notes`。今日用量按评分时的类别及卡片去重，新卡重置后的首学仍计入新卡，学习步不消耗旧卡额度；没有类别标记的历史保留首次评分日的兼容口径。两端共用 `packages/shared/flashcard-review-usage.sql` 读取历史，全局与卡组分别按生效的本地学习日边界聚合；跨天到期时间按本地日历推进。两端 FSRS 使用双精度计算及相同的八位小数舍入顺序，间隔在阈值、Fuzz 和整数日决策前统一精度；Rust crate 的参考输出与共享 fixture 用于对账。

今日计划由 `@tau/shared/flashcard-schedule` 统一预算，移动端先读取不含正文的全量候选，按预算和顺序选 ID 后批量读取本轮正文与引用，首页使用同一规划器。已到期卡与本轮新卡优先，未来学习卡仅在其余队列耗尽后按各卡组提前窗口取出；全库追加额度扩展继承的默认新卡上限，显式卡组新卡覆写仍生效。会话保留同一卡的多次出现，撤销暂停不去重已完成位置；编辑改变内容后废弃旧作答与判分。移动端评分撤销回退队列结构并合并最新卡片，不回退后续编辑或暂停；恢复暂停仅调整待学区间，续批与评分、撤销共用操作锁，过期加载结果不回写会话。

闪卡的查询和写入统一在 `features/flashcards/queries.ts`：查询键按数据库分区，命令经 `bindDatabaseCommands` 绑定原库；卡组选择只读轻表；在途写入只回写原库缓存，切库后旧回调拒绝再写，跨窗口通知失效对应库。复习页挂载时按当前快照与页面时钟派生待复习队列，并将总数回写侧栏角标缓存；其余场景角标仍只读卡组轻表，不为计数加载全部卡片正文。快照加载失败记录所属数据库与原始异常（不记卡片正文）后抛给 react-query 管理重试；首屏失败展示具体原因与重试入口（不能只显示固定文案），已有快照的后台刷新失败保留当前内容。

卡片、文章、项目文档与漫步的手动/AI 制卡统一走 `services/flashcard-creation.ts` 的 `openFlashcardCreation`，由 AppShell 常驻的 `features/flashcards/FlashcardCreationHost` 承载选卡组、编辑、生成预览与草稿编辑，来源页面不挂弹窗。请求固定内容快照、数据库与可选取消信号；同一窗口仅一个制卡会话，关闭回传已保存记录；切库或插件停用只清理请求，不撤销已提交写入。生成请求按版本丢弃迟到流，重置、切库与卸载释放短任务。

插件 SDK 的 `context.flashcards` 经 `app/plugins/flashcards.ts` 注入：查卡组走 `flashcards:read`，直接创建与自动保存走 `flashcards:write`（异步准备后与每张卡写入前复核授权），`openCreate` 要求用户操作、窗口内保存由用户确认。AI 制卡只走通用 `context.ai.requestCapability("flashcardGeneration")`，无闪卡专用授权、缓存或模型分配分支；`generate` 只返回草稿，自动保存逐项返回 cards/failed，取消或拒绝授权停止后续写入。插件写入后必须经 `invalidateFlashcardViews` 刷新来源窗口原库查询（主进程通知排除来源窗口），批量部分提交后即使取消/失败也刷新。创建结果经 `services/flashcard-results.ts` 转 SDK 草稿结构：自定义引用用 `customContent`、已有正文用不透明 `contentRef`；插件输入经 `context.content.read` 核对正文身份与读取授权（本插件自有正文免业务权限）后映射内部 `contentId`，公共引用编码只在 `utils/plugin-content-ref.ts`。填空题的节点标识与唯一性由 `editorModel.validate` 统一校验。作者用法见 `plugins/tau-plugin-template/docs/flashcards.md`。

### 项目目录与文档更新

项目目录通过 `project:tree` 读取可达条目的元数据，不读取正文快照；查询按项目、资料库和连接代次隔离。可见行及交互保活行按帧批量准备完整条目，正文缓存随视口淘汰。批量导出另行读取完整正文，不依赖目录缓存。

项目工作台共享同一份目录查询，标签候选与文档树筛选从可达条目的元数据派生，候选计数按条目去重。筛选保留命中条目的所有挂载及其父级路径，展开状态只在筛选期间生效，不重写持久折叠偏好；操作仍使用完整目录的挂载身份与位置。

树按展开状态展平并虚拟化，挂载身份取条目祖先链，兄弟排序不改变身份；同一条目的多个挂载分别保留交互状态。重命名、拖动、菜单、弹窗和当前回顾行在交互期间保活，祖先折叠后隐藏保留，交互结束或挂载删除时释放。展开状态仍与思维导图共用持久偏好。

库列表与项目树共用批量选择和删除会话。删除确认固定目标、预检与执行回调；缓存刷新和 Activity 恢复不重置执行进度或失败结果。协作正文在执行前阻断，公开副本保留在线上并在确认中提示。项目多选以真实根挂载或父子边标识，多个视觉投影只执行一次；`project:remove-impact` 在影子目录上复用所有权释放算法，`project:remove-batch` 执行前核验目录指纹，拒绝确认后新增或改变的删除范围。共用父目录的边变更会影响其所在的其他项目，不能按“仅移出当前项目”处理。

条目菜单共用项目级操作宿主，执行前读取固定目标和资料库连接；弹窗退场后才切换目标，导出选项按挂载保留。标题与标签通过 `project-item:update-metadata` 差量写入，主进程在当前结构上合并，内容相同不写操作、不广播。编辑器保存按文档和连接串行，离页冲刷最后草稿；元数据通知保留未保存字段和正在编辑的正文，保存回执由原编辑器身份发布一次。正文通知只更新正文缓存，不回发元数据事件。

完整条目分别携带元数据时间与正文时间，原 `updateTime` 仍为两者最大值；目录和标题按元数据时间合并，正文按正文时间合并。初始读取、后台刷新和通知交错时拒绝过期响应；切换资料库后旧响应不能进入新库通知流。读取失败保留已有数据并提供重试。

### AI 新建、关联、删除与移动文档

项目树根目录、子条目与思维导图的添加菜单共用统一的「关联文档」入口，由项目树顶层单一 `LinkProjectContentDialog` 承载。弹窗直接使用 `EntityPicker` 多选检索卡片、文章与项目文档，自动置灰当前父目录下已挂载条目及自身/祖先节点（防成环），等待关联请求完成，失败保留弹窗以便重试，成功后刷新目录并跳转到首个关联文档；请求固定选择器打开时的资料库连接，连接替换后需重开。手动关联与 AI 共用 `project:mutate-document` 的 `link` 行为；关联标签规则见 [正文存储](/docs/architecture/content-storage.md#关联内容的标签)。

桌面 AI 默认在卡片、文章和项目文档三个工具组提供 `create_card`、`delete_card`、`create_article`、`delete_article`、`create_project_document`、`delete_project_document`、`link_to_project` 与 `move_project_document`。这些工具都声明 `write`，在异步解析 Markdown 前绑定会话资料库及取消信号。新建返回实体 ID 和正文 ID。卡片和文章使用已有创建、删除命令，项目文档经 `project:mutate-document` 在同一事务内校验目录并写入，成功后刷新活动原库的相关视图。

项目位置由项目 ID 和父条目 ID 指定，父条目 ID 为 0 表示项目根。移动支持项目树中的任意条目类型，同时核验源条目 ID 与当前完整标题，并指定目标项目、参照条目与 `before/after/inside`：前两者与目标同级，后者追加到目标内部；目标条目为 0 时仅允许 `inside`，表示项目根目录末尾。目标父目录和最终零基序号在写入事务内解析；同一项目有多个目标挂载时，必须用 `targetParentId` 明确父目录，唯一挂载可省略。移动拒绝陈旧源位置、失效或歧义目标、自身和重复挂载，移动和关联均拒绝新建环。删除仅限项目文档，返回原位置和 `stillMounted`；移动返回实际父目录和最终序号。

关联卡片或文章按目标子列表、来源类型及实体 ID 匹配已有引用并核对正文 ID。关联项目文档按目标子列表与文档 ID 匹配，复用同一条目和子树。首次关联追加到末尾并返回 `changed: true`，已有挂载返回原位置和 `changed: false`。目录与正文持有的细则见 [正文存储](/docs/architecture/content-storage.md)。

### 音视频笔记

视频笔记（`video_notes` / `video_note_item`）与音频笔记（`audio_note_sources` / `audio_note_entries`）数据独立，界面共用 `components/MediaNote/`：`TranscriptColumn`（播放器插槽 + 跟随转录、划选摘录、字幕拖入、说话人行）、`MediaNotesStage`（多篇笔记，条目读写由 `MediaNoteItemsApi` 注入，工具按钮与编辑器扩展由宿主给出）、`useMediaNoteTranscription`（订阅任务与结果、平台字幕、字幕导入与撤销；取文件、写库与保存前再加工由宿主传入）、`noteMarkers`（扫描正文时间点生成刻度）。视频页的 `MaterialColumn` / `NotesStage` 与音频页 `AudioNoteView` 都是这些部件的薄包装；两页都有 `embedded` 模式供白板抽屉使用（上半转录、下半笔记，对话盖在上面，不接管项目文档树与 ⌘J），视频嵌入时不放播放器，转录跟随、时间戳与截帧都作用于画布上的视频元素（`externalVideoElement`），⋯ 里不出「挂载字幕」；对话面板与转录工具按 `media` 切换会话 scope（`video-note-chat` / `audio-note-chat`）、提示词与文案。

单条转录与 AI 断句由 `components/MediaNote/transcription.ts` 执行，`transcriptionTasks.ts` 按媒体类型、资料库连接与条目持有任务、取消信号和进度；列表批量转录共用同一执行权与结果广播。同条目跨页面不重复启动，页面隐藏或卸载不取消任务，重开订阅已有进度；完成即写入原库并通知，离页期间的已保存结果在重新订阅时从原库读取，任务表不长期保留转录正文。字幕替换取消同条目的在途转录与断句，迟到结果不能覆盖替换内容；切库或连接换代清理旧任务与快照。任务只在当前应用运行期间保留。

音频笔记的来源 `meta_info` 为本地文件（只存路径）、远程地址、资料库内录音（`recording` + `resourcePath`）或音频插件引用。播放与转录要本地文件：远程地址走 `remote-audio-cache`，插件音频走主进程 `online-audio-cache`（身份 = 插件 ID + 规范化引用，索引与文件同在资料库下 `online-audio-cache/`，索引只存文件名）；未缓存时先用插件直链在线播放并后台缓存。波形峰值由主进程 `audio-peaks` 用 ffmpeg 解码为 8 kHz 单声道、每 0.25 秒一个峰值，按路径 + 大小 + 修改时间缓存在应用目录；取不到时退成普通进度条。表名避开已退役旧音频笔记的 `audio_notes` / `audio_note_item`；实体 kind 与项目条目类型为 `audio-note`，编号高水位计入旧记录。

录音会话为渲染端应用级单例（`components/MediaNote/recordingSession.ts`），MediaRecorder 每秒一段 Opus/WebM 经主进程 `audio-recording` 追加到资料库 `recordings/<会话>.webm.part`，旁写 JSON 记所属笔记；结束时 ffmpeg `-c copy` 重新封装补时长与索引后移入 `resources/`（失败保留原文件）并写回 `meta_info`，页面随后自动转录；启动后存在的会话可恢复或丢弃。

说话人区分为音视频笔记共用的可选能力：运行包（sherpa-onnx 分离程序 + 切分与声纹模型）按平台固定清单 `services/speaker-diarization/bundle-<平台>.json` 下载校验，装进模型存放位置的运行时目录，主进程以子进程调用（先用 ffmpeg 从音频或视频文件抽出 16 kHz 单声道）；`assignSpeakers` 把每句归给时间重叠最长的说话轮次，编号按出现顺序为 S1、S2，写回转录段 `speakerId`，改过的名字存条目的 `speakers`（`audio_note_sources.speakers` / `video_notes.speakers`）。界面流程在 `components/MediaNote/useMediaNoteSpeakers`：本机转录时经 `refineSegments` 在保存前自动区分（设置 `transcription.diarizeSpeakers` 或本次转录设置），失败只提示、照常保存；平台字幕与导入字幕没有本机音频，只在 ⋯「区分说话人」手动触发，先经宿主的取本地文件缓存媒体。手动区分任务按媒体类型、资料库连接与条目共享，离开页面后继续，重开接回进度；替换字幕、重新转录或断句会作废旧任务。归属与名字在同一事务核对原字幕和原归属后写入，只补 `speakerId`，迟到结果不能覆盖新字幕或人工修正；只分出 1 位时不写 `speakerId`。改名、合并、改归由 `SpeakerDialog` 完成，视频页另给这位说话人最长几段发言的截帧（隐藏 video 元素截取，跨域截不出时不显示）。运行包发布见 [说话人分离运行包](/docs/guides/ops-client-build-install.md#说话人分离运行包发布到-r2)。

音视频库聚合全部 `video_notes` 与 `audio_note_sources`，项目条目只是挂载引用；从项目移除或删除项目不删除媒体源及笔记。库内彻底删除先汇总项目、共享正文和跨文档引用，再清理所有项目挂载与媒体源；媒体项目项下的子文档提升到原挂载位置，正文按持有计数释放。白板音频元素「打开音频笔记」按来源 `audio-note:find-or-create`，同一段音频共用一份笔记，不建白板实体引用；没有项目挂载的音频笔记通过 `audio-note-detail` 独立页承接跨文档时间戳和脉络定位。

管理字段、标签、观看状态和进度写入不改变 `update_time`，该字段保留为字幕导入的并发哨兵。共享的 `components/MediaNote/libraryQueries`、`useMediaPlaybackTracking` 与 `recordingSession` 分别负责按库连接隔离的实体查询、位置恢复和播放上报、跨页面录音；项目页与独立详情复用这些能力。进度通过 `media-note:progress` 按库和连接更新单条缓存，管理变更通过 `media-note:changed` 失效对应库。手动撤回完播通过媒体行的 `auto_complete_suppressed` 持久保存，重连后继续生效；只有实际播放离开完成区间后才解除，元数据上报不解除。媒体删除的索引清理与删除通知在主库事务提交后执行。

音视频库的交互式批量删除经 `media-note:delete-selected` 一次提交，条目分别以独立事务提交并返回失败身份，库级失效在整批完成后广播。项目与音视频批次通过带操作身份的 `batch-delete:progress` 汇报已处理数；进度订阅在命令结束时释放。

本地目录按异步目录流分批扫描，续扫游标只属于发起资料库连接；单批限制发现文件数与遍历条目数，关闭导入时释放扫描。导入重新读取完整文件哈希，在最终写入事务中查重；旧采样指纹不作为内容相同的证据。

### 卡片库

AI 的「卡片工具」由 `mcp/providers/card-tools.ts` 默认注册：`set_card_pinned(cardId, pinned)` 显式设置或取消置顶，`update_card_tags(cardId, tags)` 整体替换标签（空数组清空，名称去首尾空白与重复项）；两者均声明 `write`，按现有工具权限审批。工具只接受卡片实体 ID，数据库与取消信号取执行上下文，经 `bindDatabaseCommands` 调用原库 `patchScopedCard`；只写对应元数据字段。成功后复用 `features/cards/cache.ts` 单卡并入原库缓存，仅原库仍为活动库时发布本窗口卡片更新事件，其他窗口沿用主进程广播。

`features/cards/queries.ts` 按 `["cards", databaseName, "all"]` 隔离缓存，仅数据库就绪时读取；列表走主进程轻表（content 为截好的预览块），单卡全文按需经 `["cards", db, "detail", id]`（预览弹窗、导出与演示动作）。写入与卡片创建/更新/删除事件按 id 单卡并入缓存（事件载荷即全量卡片，跨窗口按 id 回查后广播），不做整域失效。`cards:*` 命令在主进程校验数据库身份，元数据只提交字段补丁并在当前记录上合并，拒绝跨库或已删除卡片写入。CardDatabaseView 经必传 `onUpdateCard(id, patch)` 接入宿主写入；连接列数据走 `useContentLinksByContentIds`，筛选结果只用于列表展示；时间组用本地自然日/周一周/自然月。标签持久化为名称字符串，表格保存标签补丁时按列选项把选项 ID 转回名称，不能保存通用多选组件的 UUID。

卡片墙与表格使用同一预览宿主，正文就绪前由文档会话状态控制显示。列表摘要使用有界静态投影，不创建 Editor、执行插件或查询引用全文；正文和元数据按所属身份增量更新。

视图与排序由 `features/cards/preferences.ts` 按库持久化；视图切换经 `usePageBreadcrumb` 挂标题栏面包屑。筛选只剩标签条件（卡片墙/列表/表格共用同一会话查询，数据库视图将其与内置筛选叠加、会话条件不写入用户视图）；卡片库不设页内搜索——语义检索走命令面板，空态文案引导同一入口。卡片详情页（card-detail，match params 按 id 去重，连接 chip 经栈机异参原位更新）数据 = `useCardDetail` 单卡全量（含 linkCount），正文由 ContentEditor 文档会话持久化，元数据即时 patch；显式连接不经卡片元数据，存主库 `content_links`（按 contentId 绑定），脉络浮层与 ⋯ 菜单都走 `content-links:add/remove`（原子双边）。播客由插件 `tau.podcast` 经对象动作与详情区块提供，宿主不再持有卡片、文章、项目文档的播客。

**卡片数据库视图**：`CardDatabaseView` 与专属链接插件只服务卡片页，通用 Database 留共享层。视图、筛选/排序/分组、列宽按库持久化（`databasePreferences.ts`，tau-card-database-views，库名去 .db 后缀；只读取当前版本，每个新库从默认视图初始化，不继承旧模板）；实例按库重建，旧实例迟到回调只持有原库动作不认领新库；跨窗口配置经 `view.receive/remove`、`views.reorder`、`column.resize` external 命令接入，不监听 props 覆盖内部状态。宿主经 `dispatch(command, "external")` 接入确认更新（`rows.apply` 提交字段差量、`rows.receive` 提交确认快照），变更事件携带 user/external 来源，保存回调只消费 user 事件。

### 脉络（features/context）

AI 的「内容连接工具」由 `mcp/providers/content-link-tools.ts` 默认注册：`add_content_link(fromContentId, toContentId)` / `remove_content_link(fromContentId, toContentId)` 直接按 `contents.id` 增删双向显式连接。两者均声明 `write`，数据库与取消信号取执行上下文，经 `bindDatabaseCommands` 调用 `content-links:add-by-content-id/remove-by-content-id`；主进程校验两份正文存在并规范化无向边。返回 `changed` 区分实际变更与无需变更，正文内联引用不经此工具删除；连接列表和脉络缓存沿用主进程按库广播失效。

卡片、文章、项目文档详情的元信息行挂 `ContextBadge`（文章经 ArticleHero 的 extraMeta 插槽），数据走 `useEntityContext(ref)` → 主进程 `entity-context:get`，分区与数据源：

- **连接**：content_links 显式连接 ∪ 正文内联引用（去重），内建于浮层、四种内容实体通用；添加/解除由脉络域的 `ContextLinksSection` + `ContentSelectorModal` 承载（四实体互连，按 contentId 排除自身与已连）。
- **被引用**：索引库 `entity_refs`，由后台 `entity-context` 模块连库对账、经正文写入总线增量维护。
- **共用正文**（含 Notebook 笔记与视频、音频笔记投影；视频笔记行打开项目视频页，音频笔记行打开音频笔记页）。
- **被关联**：按自身与共用正文身份查 `plugin_links` 入边（`to_created_at` 须等于目标当前创建时间，孤儿与自环不算），类型名与图标经 `useEntityKindMeta` 取插件声明；数字 ID 引用类型的创建时间查询在无业务依赖的 `tables/plugin-ref-kinds.ts`（脉络与 plugin-refs 共用）；移动端 `entity_context.rs` 的 `plugin_links_of` 同口径，改规则两端一起改。
- **来源 / 衍生**：主库谱系 `entity_lineage`，只记复制、从对话存下、剪藏等推导不出的事实，写入经 `recordLineage`，弱引用不级联删除；闪卡、投影、待办关联在查询时推导。
- **白板使用**：索引库 `whiteboard_refs`（按元素类型解析，连库对账 + 写事件防抖对账）。

「把 A 的内容复制/存成 B」的入口必须记谱系（共用正文投影不记）。插件写入（plugin-entities/plugin-links/plugin-transaction/plugin-data:restore）与正文连接写入已在脉络写事件白名单。变化广播 `entity-context:changed` 按库失效；点击经 `features/context/open.ts`；其他域加分区复用 `ContextSection` / `ContextRow`。

**外部材料**（摘录、PDF 标注、剪藏）：地址统一为 `MaterialRef`（`src/entity/material.ts`，由谱系端点 LineageNode 收纳、不扩 EntityRef），展示信息由主进程 `material:resolve` 解析，打开经 `services/open-material.ts`；材料转卡片记谱系 `excerpt_of`，源端删除后保留引文不可打开。摘录按提供方驱动：展示只用提供方名 · source_title · location（`entity/excerpt/display.ts`，主进程/索引/移动端同口径），打开交给 `services/excerpt-providers.ts` 登记的提供方，未登记回落 url；不按 `source_type` 写分支，新来源 = 新提供方（内置用保留名，插件用插件 ID），写入经 `ExcerptTable.syncSource / patchSource`。材料动作清单单一来源 `services/material-actions.ts`。新增材料类型同步四处：`MATERIAL_KINDS`、`tables/material.ts` 解析、`material-index.ts` 索引候选与 `search-details.ts`、`open-material.ts` 打开目标。白板元素指向正文实体存 `entityRef: {kind, id}`，直接持有正文存 `contentId` 并在 `src/entity/whiteboard-refs.ts` 为该类型加 case；改白板/引用解析规则必须把 `whiteboard-indexer.ts` 的 `WHITEBOARD_REF_VERSION`（引用索引 `REF_INDEX_VERSION`）加一，否则已索引数据不重解析。

**「相关」分区**（`entity-context:related`，浮层打开时才取）：节向量均值前 50 近邻，排除已有关系（自身/共用正文/显式连接/引用/谱系两端，清单在 `context-related.ts` 的 relatedExclusions），相似度阈值 `index_meta.related_similarity_threshold` 按嵌入指纹与向量规模重抽样，最多 5 条（标题 + AI 要点，不显示相似度，不计关联数）；内容行可直接添加连接，连接后因已有关系移除。

### AI 元信息与洞见

后台 `content-ai-queue` 根据正文变化生成标题、要点、概念和主张，主库 `content_ai_meta` 按 content_id 保存生成版本及正文指纹。模型功能分配决定是否运行，正文删除在同一事务清理元信息。卡片 AI 标题只用于标题场景，正文预览仍取原文；跨域查询批量关联元信息，变更按库和 contentIds 增量更新。

文档洞见由 `content-insights` 在用户请求时生成，结果及处理状态存 `content_ai_insights`。共享 `useInsightsView` 负责报告与原文标记，标记是装饰而非正文修改；建立连接才通过内容命令写入正文或关系。

`topic-insights` 沿子主题、主题到全局分层生成洞见，项目回顾与知识地图共用候选与证据口径。结果存 `knowledge_ai_insights`，处理状态为 open / deferred / linked / dismissed。提问向量只服务对应洞见，不混入普通正文检索。连接、派生卡片与对话各走现有领域服务，不在视图中重建数据关系。

知识地图与首页只展示 bridge、asked、pattern、chain、gap 宏观信号；dup 与 conflict 由单篇内容洞见承载。图谱采用主题与状态筛选的平铺清单，目标正文通过 `ContentDock` 并排编辑。写卡片复用全局 `AssistDock` 的「洞见材料」视图；历史对话依据来自同库 JSONL，会话或单条记录不可用时逐项降级。

洞见行动由 `knowledge-insights:action` 在主进程按发起库与连接校验后执行。稳定身份匹配洞见，待办编号、草稿卡及产出引用保存在原结果 JSON 中，重分析保留行动关系；待办创建、材料挂载与暂缓状态在同一事务完成。空草稿不消费洞见，正文成功持久化后经写入总线闭环；从卡片转入文章会复制当前正文并转移撤回责任。Compose 待摆素材随产出关系保存，固定素材组身份去重，白板提交屏障确认后才消费，失败与停驻保留待执行状态。已完成与暂缓条目可回到产出内容或对应待办。关联及待办撤销绑定原连接，旧库回调不操作新库。

候选计算在 `topic-insights-candidate` Worker 的独立只读索引连接执行，主进程持有调度、模型调用、引用校验与落库。只返回选中候选和证据，不传整库向量；只读展示不触发冷重算。取消检查贯穿查询与计算，回包、模型请求和写入前复核运行代次、原库及索引指纹。维护入口等待实际读线程退出，见 [主进程](./main-process.md)。

长文按节建立 `content_sections`，全文和向量各引用自己的索引版本；只清理无人引用的版本。切块规则变化推进 chunk-version，重建仅在完整成功后推进完成指纹，部分失败保留已完成结果并续跑。检索先取块再按实体去重，定位交给 `openEntity(ref, { at })`；越界安全退回，不替用户切换对话分支。具体采样与预算参数以索引和候选核心为准。

### 创作模式

文章与项目文档详情页参数 `layout=compose`（省略 = 普通详情），元信息行 `ComposeModeToggle` 开关，切换走 `navigator.push` 栈机原位更新，编辑器不重挂（正文栏子树两态键控不变；正文栏宽度是全局偏好，窄窗收起白板）。素材板 = 一页 `white_board_contents` + 主库 `compose_boards`（按 content_id 绑定，存写作意图与「不要」），**不建 white_boards 行、不出现在任何白板列表**；正文删除经 `ContentTable.deleteContent` 释放，脉络「被使用」显示为「创作白板」并带 `compose` 打开回创作模式。召集资料由 BACKGROUND 模块 `compose-gather` 做（意图嵌入查节级近邻 + 概念补召回 → 槽 `contentInsights` 一次调用分组；`compose:gather/cancel/gather-phase`）；段落亮起只比白板资料（`compose:paragraph-similarity`，不调模型）；建板先把脉络连接摆成「已关联」（不记「不要」），召集同样排除已关联。白板 → 正文只有卡面「引用」小签（`features/compose/insert.ts` 插入/撤掉 content-link），无拖拽。两栏经 `features/compose/session.ts` 会话 store 共享状态；嵌入白板的宿主定制走 DocumentHostContext（allowDock、cardAccessory），白板包不认识创作模式。素材板资料不进脉络分区：经 ContextBadge 的 extra 插槽放 `ComposeBoardEntry`（`compose-board:summary` 计数）。检查连接复用洞见视图的 getSeed / reportExtra / targetAction / copy。项目文档详情（EditProjectItem）同样接入，其目录在创作模式下让位，白板栏在文档区右缘展开。

素材板使用 v3 托管白板文档的一页，复用 `BoardCanvas` 的文档会话与提交屏障。召集结果按批次串行排队，先解析资料的稳定实体引用，再按提交时的画布内容布局；批次在实际提交后出队。解析期间的无关文档变化保留批次，画布失活时等待恢复，资料库或正文身份变化时丢弃过期批次。召集来源与相关原因存入元素的业务数据，文档投影和卡面从同一份数据读取；资料计数同时扫描正常区与恢复区，按稳定实体去重。

### 知识地图（features/knowledge-map）

全局页面 `knowledge-map`，入口在标题栏（`KnowledgeMapToggle`，详情页点击带 focus 节点键），不进侧栏；命令面板有页面命令。数据 `useKnowledgeMap` → `knowledge-map:get`（离线地图 + 节点展示信息），页面 `toGraphItems` 转 LinkGraph 的 GraphItem。节点 = 卡片、未删文章、非引用型且有正文的项目文档（共用正文只出一个）；边 = content_links 显式连接 + 引用索引 entity_refs；语义近邻有入度上限（防长文成枢纽）。图谱实例只按节点键、下标与有效连线做拓扑比较（标题变化不重建画布）；高亮差量提交，拓扑变化在现有实例上更新并保留位置与视口。筛选只降淡未命中；生长动画与里程碑在 `milestones.ts`。

### Database 共享层接入

通用模型、视图、查询投影和扩展归 `@tau/database`，桌面统一通过 `features/shared/database/DesktopDatabase` 接入。包内声明、字段、公式和视图协议见 [Database 架构](/packages/database/docs/architecture.md)；宿主只装配资源、正文和应用链接等扩展，不在通用包引用桌面业务。

实例按资料库和表身份建立，视图切换保留实例。data、columns 和 viewConfig 是初始值，后续确认更新经 external 命令进入，保存只消费 user 变更。字段差量在主进程读取最新记录后合并并核对提供的原值；关联格子变化必须带字段原值，含关联列的整表替换必须带列与行基线。写入携带的列基线即使只改行也会校验，冲突整笔拒绝。卸载后的补存核对原库、原行和预期旧值，拒绝已删除或冲突目标，不恢复旧整表快照。确认快照保留其他本地草稿。

数据表差量写入、查询定义更新和独立条目删除由各自命令管理写入事务，分发器不再追加外层事务，`query-database:changed` 在提交完成后广播。独立条目删除将条目与表持有释放放在同一事务中，并在通知中携带所属资料库、表 ID 和 `deletedItemId`；窗口级实体监听取消在途详情及列表读取，详情进入缺失态、列表失效，隐藏页面恢复时也不能复用已删除条目的旧缓存。关联目标沿自身订阅刷新，其他内嵌持有继续有效。

按可读标题解析出的关联行可通过 `requiredRelationTargets` 声明提交条件；主进程在写入事务内校验目标表存活与目标行存在，避免解析后被删除的目标在归一化时静默丢失。未声明此条件的既有写入继续沿用关联清理语义。

行详情关闭或切换前等待正文插槽 flush。异步正文创建和关联再次核对库与行身份；无法关联的临时正文交给回收流程，不因迟到回调重建行或释放错误引用。正文事件按所属库重新读取，未知归属的事件快照不直接写入缓存。

**正文持有**：表字段通过 model 的 `contentRefs` 声明正文引用。主进程 `DataTableTable` 在创建、更新、差量写入和引用变化的同一事务内计算差量并 retain / releaseDeferred，渲染端不维护引用计数。新正文使用 `createPendingContent`，正式关联时才持有；释放到零后登记待释放并保留正文，撤销或复活可恢复持有。没有 tableId 的卡片宿主仍按实体自身的正文协议处理。

**表回收**：`data_tables.ref_count` 只是提示。到期回收必须对账数据库实体、项目条目、正文数据库节点，以及本机协作和撤销历史中的真实持有；仍被引用则恢复计数并告警，持有查询未就绪或失败时保守保留。maintenance 回收表时，按实际引用复活的表重新持有其正文；正文保留规则见[正文持久化](/docs/architecture/content-storage.md#正文的业务持有)。新增 tableId 持有位置必须接入同一对账。

查询生成的独立数据库和正文查询块共用 QueryDatabasePanel，只读数据与可编辑显示配置分开，协议见 [实时查询数据库](/docs/architecture/query-database.md)。数据库列表行数和 Notebook 资料数由列表查询聚合，原库实际写入成功后再失效对应列表，失败不通知。

### 今日页面板与统计

面板定义由 `panels.ts` 提供稳定 ID、默认顺序与组件，用户布局作为有序的 `{ id, hidden }` 存主库 `home_panel_layout`。写入乐观更新，失败回滚；未注册面板保留位置，新面板按默认序追加。拖动只修改临时预览，确认后保存，取消不改持久布局。

插件面板使用带插件身份的布局 ID，由宿主提供标题、错误边界、主题和插件作用域。停用保留布局位置，运行时无关变化不重挂组件，空内容不占位。

漫步页与首页牌堆通过只读 ContentEditor 订阅当前正文，来源变化不重抽牌、不重复记录足迹；制卡读取当前正文。每日牌堆按本地日期查询，推进使用绝对 cursor，重抽与前进乐观写回并由命令持久化。已有正文会话的变化不改变牌堆身份。

`features/home/types.ts` 与 queries 是首页数据契约来源：复习数来自卡组轻表，待办和日程按当前日期取窗，最近编辑按渐进窗口和轻表合并，专注来自番茄会话聚合，趋势与构成来自统计快照差分，热力图按本地自然年读取。统计和首页共用计算核心，不各自维护口径。

分项并行查询，单项失败不阻断其他面板；失败保持可观测，不以伪造数据补齐。`withSnapshotTimeout` 只终止等待，不声称底层 IPC 已取消。分页、采样与单次展示数量由所属查询实现维护，不在架构文档复制。

### 闪卡复习的职责边界与写入协议

- `features/flashcards/views/FlashcardsView.tsx` 负责页面编排；会话流程、快捷键、延迟删除和沉浸侧栏分别位于 `hooks/`。侧栏折叠由副作用管理，Activity 隐藏时恢复、重新激活时再次折叠。
- `components/review/` 按题面、答案、评分、AI 评判、资料抽屉与完成摘要拆分；编辑弹窗只管理表单生命周期，内容区与属性区独立成组件，初始化与校验集中在 `editorModel.ts`。菜单使用渲染函数直接返回 Menu 子项，保留组件库对声明树的键盘导航解析。
- 作答输入框隔离空格、字母、数字和撤销等按键，外层复习快捷键同时检查事件目标与当前输入焦点；空输入框也不触发复习撤销。问答保留 Ctrl/⌘+Enter 提交、普通 Enter 换行，填空保留 Enter 跳空/提交，输入法组合期间不提交；Esc 仍交给页面浮层仲裁。
- 暂停与移动在主进程写入成功后更新缓存；失败保留原状态。评分、撤销和暂停互斥，写入期间禁止跳过与结束；AI 评判通过请求版本丢弃换卡后迟到的响应。输入框不自行拦截 Esc，退场统一经页面浮层仲裁。
- `flashcard:create-cards` 按逻辑候选在同一事务创建全部分组子卡或双向卡，参考资料失败时整批回滚，提交后才通知查询刷新。划词请求固定库与连接身份，切库即废弃。
- `flashcard:submit-review` 在事务中更新排期并写入复习记录，返回卡片及 `undo` 凭据（记录 ID、主进程读取的评分前排期）。`flashcard:undo-review` 只接受仍指向最新评分的凭据，校验、删除记录、恢复排期及读取结果在同一事务中完成，一次返回 `{ card, siblings }`，拒绝旧凭据与重复撤销；同源卡搁置仅在仍匹配本次写入值时回滚，保留随后手动设置的搁置。

闪卡制作与简答题答案评判共用 `llmUsageSettings.flashcardGeneration`，设置中只显示「闪卡」，判分的用量也归入该功能。提示词、结果类型与 JSON 校验由 `@tau/ai/flashcards` 与移动端共享。`user-setting.ts` 在设置加载及提交时幂等合并旧 `aiJudgement`：已有闪卡分配优先，未分配时承接旧判分模型，然后删除旧键；加载升级必须成功落盘才发布快照，失败允许重试，不保留运行时双模型回退。历史用量中的旧判分标识继续可读。

### PDF 列表、阅读页与阅读状态

PDF 域统一提供列表轻表、单条查询、创建、选择与阅读器。列表状态批量查询已有索引，不为展示列表逐个新建索引库；缩略图由渲染端懒加载引擎生成，主进程按库保存，本地文件就绪后才补齐。

整理视图使用 `pdfs.tags` 的层级路径、阅读状态与轻量书目信息。标签树挂在全局导航的 PDF 子项；列表支持多字段搜索、状态筛选与批量标签、归档操作，信息弹窗和阅读页共用元数据写入协议。

`pdf:record-open` 将待读推进为在读，`pdf:record-page` 在页数大于一且在读条目到达末页时推进为已读；已读和归档条目不因重读倒退。元数据、标签、状态和阅读位置写入均不修改表示文件内容的 `update_time`。`pdf:changed` 按资料库失效列表与详情，不失效文件字节、标注和书签缓存；在途命令及进度清理受连接代次约束。文件与索引由宿主注入阅读器，项目内嵌和独立阅读页共用核心，页面对话通过 `useScopedChat` 与作用域工具接入。

本地导入读取 PDF 内置标题、作者和文件 SHA-256；主进程在事务内按哈希创建或合并标签。目录导入可将相对目录映射为层级标签。DOI / arXiv 查询只返回书目候选，经用户选择写入；BibTeX 复制和粘贴复用相同元数据字段。

`ReaderContext` 编排每页交互，浮层向引擎声明 overlayProps，避免底层指针处理器误认页面点击。引擎标注与记录经 `useAnnotationSync` 同步，同一引擎的写入串行，导入事件不重复提交；区域标注由宿主叠加层承载。

原 PDF 标注显式导入后，`annotation_payload.nativeSourceKey` 保存按页区分的 `/NM` 身份，无 `/NM` 时使用源文件 SHA-256 指纹与页内对象引用；`nativeSourceNm` 单独保留原始 `/NM`。恢复与离屏导出按来源身份和页面绑定原对象，不修改源文件身份。旧引用身份仅在位置与批注可核对时升级，无法核对的记录保留为独立副本。标注保存完整四边形顶点，摘录来自文本层与标注四边形，`contents` 和笔记保留外部批注。原生方框与便签由 Tau 区域/页边层呈现，引擎层抑制对应对象的绘制与交互。导入绑定来源资料库连接和资源上下文，会话取消后停止后续提交；失败条目可单独重试。

目录优先使用 PDF 内置目录；不存在时，索引接口从已持久化的章节树返回推断目录，保留层级和起始页。

加密 PDF 的密码与未提交输入只由当前阅读会话在内存中持有，不写入记录、偏好或索引元数据。保活恢复重建 Viewer 内核时按当前会话密码重新打开，解锁密码也用于离屏导出和索引抽取请求；文档身份或文件版本变化后重置。索引密码随请求经主进程传给抽取 worker，源路径或文件版本变化、刚解锁的请求等待旧任务退出后再准备当前源。

标注查询按库与连接代次隔离，阅读器和白板共用同代次缓存；旧连接的迟到写入不再更新缓存，连接切换重建阅读会话。选区转卡片和截图在入口捕获资料库、连接与会话取消信号，资源上传使用同一来源上下文。写后更新缓存，数量变化才失效列表。索引结果按请求发起时的资料库与 PDF 身份写回原缓存，旧文件版本或被后续请求取代的结果不再覆盖缓存。PDF 对象中的颜色是文件数据，不能随界面主题改写；界面色板只做显示映射。引用、标注、对话和阅读状态共享当前 PDF 身份，不另建其他业务域的 PDF store。

### 驾驶舱列表排布与打开记录

项目、数据库和 Notebook 列表共用 `features/shared/cockpit`，各域提供轻量条目、文案和身份，公共组件承载展示与表单。布局和排序是按模块保存的本机偏好，置顶始终优先。

打开记录通过各域的 record-open 命令更新，不修改实体 update_time，也不记作内容编辑操作。项目保留最后打开文档，数据库记录最近打开时间，Notebook 的数据库摘要与本机详情恢复各自承担列表展示和页面定位，不能相互覆盖。

### 文章 / 卡片库的列表排布

AI 的「文章工具」由 `mcp/providers/article-tools.ts` 默认注册：`set_article_pinned(articleId, pinned)` 设置或取消置顶，`update_article_tags(articleId, tags)` 整体替换标签；参数校验、标签清理与写操作声明和卡片共用 `entity-metadata-tools.ts`。`document-write-tools.ts` 提供 `update_article_title(articleId, title)` 和 `update_project_document_title(documentId, title)`，分别调用 `articles:patch-scoped` 和 `project-item:update-metadata`；主进程按非零 `contentId` 在同一事务更新文章、项目文档与视频笔记条目的标题，保留正文、其他元数据和目录挂载，相同标题不重复写入。事务提交后才更新活跃正文会话并广播实体通知，关联侧通知包含来源窗口；项目文档工具补发本窗口目标条目的更新事件。

数据库与取消信号取执行上下文，经 `bindDatabaseCommands` 调用元数据命令，主进程校验库身份与文章存在性，并在当前记录上合并补丁；置顶沿用独立置顶命令，不改变编辑时间。成功且原库仍为活动库时刷新对应查询与本窗口实体事件；其他窗口沿用主进程广播，切库后的迟到结果不更新新库缓存。标题写入命令同时触发脉络与检索索引刷新。

列表排布复用 `features/shared/list`，卡片在轻表结果上派生排序，文章分页排序由主进程白名单映射。视图与排序偏好按各域既有作用域保存；分页和数据身份不依赖 UI 标签，组件不复制另一套列表控制器。

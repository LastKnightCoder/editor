# 待办与日程双端对齐（P0）

状态：待验收

目标：消除移动端待办与日程相对当前 Schema v24 及桌面端的数据字段断层、过时遗留 UI 和高危状态 Bug，补齐移动端优先级、标签、周期规则编辑、全局快速新建与全局搜索能力。交互设计稿见 [mockup.html](mockup.html)。

---

## 需求

### 范围（P0）

1. **数据字段与契约对齐（零 Schema 变更）**
   - 移动端原生待办完整接入 `todo_item.priority`（`none | low | medium | high`）与 `todo_item.tags`（去重归一化字符串数组），与桌面端和 `plugin_tasks.rs` 口径一致。
   - 移动端日程 DTO 补齐 `todo_item_id`、`create_time`、`update_time`、`start_time_zone`、`end_time_zone`；桌面端 [apps/desktop/src/types/calendar.ts](/apps/desktop/src/types/calendar.ts) 补齐 `endTimeZone` 字段声明。
   - 新增单条待办查询命令 `todo_get_item_by_id`，补全 `todo_update_recurrence`、`todo_skip_recurrence`、`todo_delete_recurrence_by_item` 的前端封装。
2. **修复移动端已定位的高危 Bug**
   - 清空 `dueAt` / `startAt` / `remindBefore` / `descriptionContentId`、清空周期结束条件及移出日历分组静默失效（`Option<T>` → `Option<Option<T>>`）。
   - 从通知、AI 对话、脉络、搜索、日历跳入 `todoDetail` 时不依赖 `activeGroupId`，不再误报「任务不存在」。
   - 周期任务在待办列表与首页真实反映今日打卡态，支持点击完成/取消完成，且首次打卡无规则时自动兜底创建默认规则。
   - 周期实例与完成/跳过状态由 Rust 批量返回，与 `todo_calendar_sync.rs` 复用规则、节假日缓存和原始实例身份，消除移动端前端另算排期产生的分叉。
   - 废除日历首页 `localStorage["calendar-visible-ids"]`，以 SQLite `calendar.visible` 作为日历首页、日历管理页与首页今日日程的唯一事实源。
   - 修复全天日程切定时日程写出 `start_time = NULL, end_time = NULL` 并清空提醒的问题；为 `DateTimePickerSheet` 增加 `dateOnly` 模式。
   - 修复编辑关联待办日程时把 UTC 时间戳与时区刷成 `NULL`，以及删除日历遗留关联表孤儿行的问题。
   - 修复空库无自定义分组时无法新建待办、以及 AI/UI 为普通任务设 `dueAt` 却维持 `type = "normal"` 导致不同步日历也不提醒的问题。
3. **清理过时遗留 & 补齐移动端核心 UI**
   - 详情页移除已退役的 `startAt` 选择器（仅对存量历史 `planned` 行保持只读展示）。
   - 待办列表、新建弹窗、筛选面板、详情页补齐**优先级**、**标签**、**分组选择**与**已完成筛选**；搜索同时匹配标题和标签。
   - 待办详情页补齐**周期规则编辑器**（`RecurrenceSheet`）与今日**跳过本次**操作。
   - 全局 `+` 菜单恢复「待办」入口，并确保保活状态下重复触发可直接拉起新建待办 Sheet。
   - 日程详情页补齐**提醒展示行**，并根据 `todoItemId` 直达对应待办详情页（取代硬编码中文日历名判断）。
   - 移动端全局搜索（FTS + LIKE 双通道）与 AI 宿主工具同步接入待办与日程的新字段与版本校验。

### 不在 P0 范围内（留待 P1 / P2）

- **P1**：移动端文档待办聚合视图与关联笔记（`todo_note_link`）、简化桌面/移动 `normal/deadline` 类型心智并引入 Inbox 与批量逾期顺延、桌面端提醒 Snooze / 持久化去重 / 全局快录快捷键 / 列表拖拽排序、日程原生重复事件与多笔记关联。
- **P2**：外部日历只读 ICS 订阅与系统日历（EventKit / CalendarContract）双向同步、移动端桌面小组件、基于 `data_change_log` 的待办与日程增量同步合并。

---

## 现状（调研结论）

移动端存在明显的**分层割裂**：`migrator.rs` 与插件数据层（`plugin_tasks.rs`）已支持 `priority`、`tags`、`todo_item_id`、时区等新列，但原生 UI、原生 Rust DAO 与 AI 工具仍停留在旧模型：

| 域             | 当前问题                                                                                                                                                                  | 代码位置                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 待办字段       | `TodoItem` 及创建/更新 payload 缺少 `priority`、`tags`；`UpdateTodoItemPayload` 用 `Option<i64>` 导致 `null` 无法清空 `dueAt/startAt`                                     | `apps/mobile/src-tauri/src/database/todo.rs`、`todo_items.rs`                                                                  |
| 待办加载       | 无 `todo_get_item_by_id`，`TodoDetailPage` 靠 `groupId` 拉整组再 `find`，跨入口/冷启动报「任务不存在」                                                                    | `apps/mobile/src/features/todo/TodoDetailPage.tsx`                                                                             |
| 周期状态       | 列表与首页读 `todo_item.is_completed`（周期任务恒为 `false`）；前端 `recurrence.ts` 缺月末夹紧/节假日/次数限制；无规则编辑 UI                                             | `TodoItemTree.tsx`、`HomeDashboard.tsx`、`recurrence.ts`、`todo_recurrence.rs`                                                 |
| 遗留 UI        | `TodoDetailPage` 仍暴露退役字段 `startAt`；全局 `+` 移除待办但 `todo.page.tsx` 残留 `openCreate`；空库新建报 `error.groupRequired`                                        | `TodoDetailPage.tsx`、`TodoPage.tsx`、`QuickCreateMenu.tsx`                                                                    |
| 日历可见性     | `CalendarHomePage` 读 `localStorage["calendar-visible-ids"]`，`CalendarManagePage` 与 `useTodayAgenda` 读 DB `calendar.visible`                                           | `CalendarHomePage.tsx`、`CalendarManagePage.tsx`、`useTodayAgenda.ts`                                                          |
| 日程字段与编辑 | `CalendarEventDto` 缺 `todo_item_id/update_time/start_time_zone/end_time_zone`；全天切定时未初始化时间；编辑关联日程误清空 UTC/TZ；删日历留孤儿映射；详情不显示提醒       | `calendar_types.rs`、`calendar_events.rs`、`calendar_calendars.rs`、`CalendarEventEditPage.tsx`、`CalendarEventDetailPage.tsx` |
| 搜索与 AI      | `search.rs` 与 `reconcile.rs` 未索引待办/日程；`taskTools.ts` 缺 `priority/tags`、`create_todo` 漏设 `deadline`、`archived: true` 无效、日程 `revision` 假冒 `String(id)` | `search.rs`、`reconcile.rs`、`taskTools.ts`、`approvalPreview.ts`                                                              |

---

## 方案

所有 P0 所需列均已在 Schema v24 存在，不新增迁移版本。按 4 个模块顺序推进：

### 模块 1：移动端 Rust 后端 + IPC 契约对齐

1. **Todo 读写（`todo.rs`、`todo_items.rs`、`todo_recurrence.rs`、`plugin_tasks.rs`）**
   - 抽取共用 `const TODO_ITEM_SELECT` 统一 5 处重复查询，列尾追加 `ti.priority, ti.tags`。
   - 将 `plugin_tasks.rs` 中的 `normalize_tags` 与优先级校验抽为 `pub(crate)` 复用，保证原生与插件写入口径 100% 一致。
   - 抽取公共 `present` 反序列化器（原位于 `calendar_types.rs`），把 `UpdateTodoItemPayload` 的可空字段（`description_content_id`、`start_at`、`due_at`、`remind_before`）与 `UpdateTodoRecurrencePayload` 的可空字段（`weekdays`、`month_day`、`year_month`、`year_day`、`end_date`、`max_occurrences`）全部改为 `Option<Option<T>>`。
   - 新增 `#[tauri::command] pub fn todo_get_item_by_id(app, payload: TodoIdPayload) -> Result<Option<TodoItem>, String>`（`get_item_by_id` 改为 `&Connection` 只读），注册至 `lib.rs`。
   - `ListItemsByTypePayload` 增加 `#[serde(default)] pub include_archived: bool`，支持 AI 工具查询已归档待办。
   - `todo_items.rs` 写入后调用 `trigger_reconcile(&app)` 触发索引刷新。
2. **Calendar 读写（`calendar_types.rs`、`calendar_events.rs`、`calendar_calendars.rs`）**
   - `CalendarEventDto` 增加 `todo_item_id`、`create_time`、`update_time`、`start_time_zone`、`end_time_zone`；事件列通过 `COALESCE` 与 `todo_calendar_mapping` 子查询让系统日历的截止/周期事件也能直接带出 `todo_item_id`。
   - 修复 `calendar_event_update`：按请求设备时区换算出的时刻判断是否改期，未改期时原样保留墙钟、UTC 与时区字段；若非全天且有起止时间，统一校验 `end >= start`。AI 日程更新/删除必须携带 `revision`，并在写事务中校验 `expectedUpdateTime`。
   - 修复 `calendar_delete`：删除事件前先清理 `todo_schedule_occurrence`、`doc_task_calendar_link`、`todo_calendar_mapping`、`pomodoro_calendar_mapping`，并为每个被删事件记录 `write_operation`。
   - `UpdateCalendarPayload.group_id` 改为 `Option<Option<i64>>`。
3. **前端 IPC 与类型（`services/tauri.ts`、`src/types.ts`、`features/calendar/types.ts`、`apps/desktop/src/types/calendar.ts`）**
   - 补齐 `TodoPriority`、`priority`、`tags`、`todoItemId`、`createTime`、`updateTime`、`startTimeZone`、`endTimeZone`。
   - 封装 `todoGetItemById`（经 `withAssistantItems` 补全 `segments`/`occurrenceState`）、`todoUpdateRecurrence`、`todoSkipRecurrence`、`todoDeleteRecurrenceByItem`。
   - 新增 `todo_get_recurrence_days`：单次最多查询 1000 项待办、一年日期，返回原始日期、实际日期及完成/跳过状态；前端超过批量上限时分批请求。
   - 失败行为：参数校验失败或目标不存在返回明确 `Err(String)`，事务回滚，前端 Toast 提示并保留编辑态由用户重试。

### 模块 2：移动端待办 UI、周期编辑与首页对齐

1. **数据流与状态修复**
   - 新增 `useTodoItemById(todoId)` hook，`TodoDetailPage` 直接按 `todoId` 查询。
   - 列表与首页接入今日周期完成状态（按当前可见周期任务批量查询今日完成/跳过状态，并与 `["todo"]` 查询键同步失效），列表勾选复用与桌面一致的视觉语义（周期任务未打卡为虚线圈、打卡后为 `--tau-ok` 绿圈，一次性任务完成为 `--tau-accent`，逾期边框为 `--tau-danger`）。
   - `features/todo/recurrence.ts` 只聚合原生返回的周期实例与热力图状态；读取与打卡写入共用后端排期规则。查询键包含本地日期和时区，午夜及恢复前台时切换到当天。
   - 普通任务设置 `dueAt` 时自动联动将 `type` 切为 `deadline`；清除 `dueAt` 时切回 `normal`（`recurring` 不受影响）。
   - 新建待办时若当前库无自定义分组，自动创建默认分组（本地化「默认清单」），不再卡死在 `error.groupRequired`。
2. **UI 变更（详见 [mockup.html](mockup.html)）**
   - **待办列表（`TodoPage` + `TodoItemTree`）**：行内展示 3 阶信号条优先级徽章（`high/medium/low`）与中性 `#tag` 胶囊（最多显示 2 个 + `+N` 溢出）；筛选 Sheet 扩充为「状态（全部/未完成/已逾期/已完成）+ 优先级（多选）+ 标签（多选）」，工具栏下方展示可一键清除的已选筛选条；页内搜索同时匹配标题与 `#tag`。
   - **新建待办（`CreateTodoSheet`）**：从仅填标题+类型升级为紧凑快建面板：标题输入 + 底部一排可选胶囊（分组、优先级、标签、截止日期、类型/周期），不增加必填门槛。
   - **全局 `+` 菜单（`QuickCreateMenu` + `useQuickCreate`）**：加回「待办」项，使用 store 触发器替代空依赖 `useEffect`，确保保活的 `todo` 页再次进入也能立即弹出新建待办 Sheet。
   - **待办详情（`TodoDetailPage`）**：移除 `startAt` 胶囊（仅历史 `planned` 行只读显示）；属性胶囊区调整为「分组、类型、优先级、截止日期/周期规则、提醒」+ 独立标签行（`#tag` 胶囊 + `+ 添加标签`）；点优先级弹 `ActionSheet`，点标签弹 `TagPickerSheet`（已有标签快速点选 + 输入新建 + 删除），点分组弹分组 `ActionSheet`，全部实时保存。
   - **周期规则编辑（`RecurrenceSheet`）**：点周期规则胶囊弹出 BottomSheet，支持切换频率（每天/工作日/每周/每月/每年）、调整间隔步进器、周几多选（每周）、日期选择（每月几号）、跳过法定节假日开关、结束条件（永不/指定日期/重复次数），以及「保存规则」与「移除重复」；今日打卡卡片并排提供「今日打卡」与「跳过今天」按钮，热力图区分已打卡（`--tau-ok`）、已跳过（中性斜纹/弱化点）与未打卡。
   - **首页今日待办（`HomeDashboard`）**：过滤掉今日未排期或今日已完成/已跳过的周期任务，展示优先级徽章，点击待办行直达 `todoDetail`。

### 模块 3：移动端日程 UI 对齐

1. **日历可见性单源化**：移除 `CalendarHomePage` 的 `localStorage["calendar-visible-ids"]`；日历首页与管理页共用可见性写入 hook，同一日历提交期间禁用重复切换，不同日历可以独立提交；保存后失效 `["calendar"]` 与首页今日日程缓存。
2. **全天 ↔ 定时切换修复**：`CalendarEventEditPage` 关闭全天时若 `startTime/endTime` 为空自动补齐 `09:00–10:00`，按原提醒是否非空决定是否套用目标模式默认提醒；`DateTimePickerSheet` 新增 `dateOnly?: boolean` 隐藏时分控件。
3. **详情页补全**：`CalendarEventDetailPage` 信息卡片新增「提醒」行（复用 `useReminders("event", eventId)` 与 `summarizeReminders`）；存在 `event.todoItemId` 时展示关联待办入口卡片，点击直达 `todoDetail({ todoId: event.todoItemId })`。

### 模块 4：移动端全局搜索、AI 工具与三语词典

1. **全局搜索双通道**：
   - `reconcile.rs` 将未归档的 `todo_item`（索引标题 + 标签 + 所属分组名）与用户日历的 `calendar_event`（索引标题 + 地点 + 日历名，跳过系统日历投射事件避免与待办重复）写入 `idx.content_fts`。
   - `search.rs` 在 `SEARCH_TYPES`、`unified_like_sql`、`hydrate_unified_result` 同步支持 `"todo"` 与 `"calendar-event"`。
   - 前端 `SearchPage.tsx` 与 `search.page.tsx` 增加对应类型标签与点击跳转（`todo` → `todoDetail`，`calendar-event` → `calendarEventDetail`）；`ContentLinkPickerSheet` 显式传 `CONTENT_LINK_SEARCH_TYPES`，不受影响。
2. **AI 工具对齐（`taskTools.ts`、`approvalPreview.ts`）**：
   - `query_todos` / `create_todo` / `update_todo` 补齐 `priority`、`tags` 与 `archived: true`；设/清 `dueAt` 自动同步 `deadline`/`normal`；`findTodo` 改用 `todoGetItemById`。
   - `eventView.revision` 改用 `String(event.updateTime)` 并在更新/删除时做真实版本校验；修复 `eventSchedule` 跨夏令时减 1 天偏移。
   - 审批卡片补齐 `priority`、`tags`、`location` 变更对比展示。
3. **三语词典**：同步更新 `todo`、`calendar`、`home`、`search`、`quick-create`、`aiChat` 下的 `zh-CN` / `zh-TW` / `en-US` JSON 文件。

### 主流程

```mermaid
flowchart LR
    A["日历首页 Chip / 日历管理页开关"] --> B["calendarUpdate(id, visible)"]
    B --> C["SQLite calendar.visible (唯一事实源)"]
    C --> D["失效 ['calendar'] 与首页今日日程"]

    E["通知 / 搜索 / AI / 日历详情"] --> F["push('todoDetail', { todoId })"]
    F --> G["todo_get_item_by_id(todoId)"]
    G --> H["不依赖 activeGroupId 直接渲染详情"]

    I["编辑待办 (priority / tags / dueAt=null)"] --> J["Rust Option<Option<T>> + normalize"]
    J --> K["事务写库 + 同步系统日历 + trigger_reconcile"]
    K --> L["FTS 索引与 UI 缓存同步刷新"]
```

```rust
// Rust 可空字段更新语义（todo_items.rs / todo_recurrence.rs / calendar_calendars.rs 共用）
// None => 未传，保留旧值；Some(None) => 显式传 null，清空；Some(Some(v)) => 写入新值
let next_due_at = payload.due_at.unwrap_or(current.due_at);
let next_type = resolve_todo_type(&current.r#type, payload.item_type.as_deref(), next_due_at);
```

```ts
// 全天 <-> 定时切换（CalendarEventEditPage.tsx）
function toggleAllDay(draft: EventDraft): EventDraft {
  const nextAllDay = !draft.allDay;
  if (!nextAllDay) {
    return {
      ...draft,
      allDay: false,
      startTime: draft.startTime ?? DEFAULT_START_MINUTE,
      endTime: draft.endTime ?? DEFAULT_END_MINUTE,
      reminders: draft.reminders.length > 0 ? defaultTimedReminders() : [],
    };
  }
  return {
    ...draft,
    allDay: true,
    reminders: draft.reminders.length > 0 ? defaultAllDayReminders() : [],
  };
}
```

---

## 决策

- **全局搜索去重**：全局搜索仅索引用户日历中的独立日程和待办排期块，跳过系统日历的「截止任务 / 周期任务 / 番茄钟」投射事件，避免搜索同一个词出现待办与日程两条重复结果。
- **普通任务截止时间联动**：在移动端新建/详情 UI 与 AI 工具中，给 `normal` 任务设置 `dueAt` 自动切为 `deadline`、清空 `dueAt` 切回 `normal`，减少手动切换类型的心智负担。
- **桌面端本次边界**：本次 P0 桌面端仅补齐 `CalendarEvent.endTimeZone` 类型声明；桌面端列表拖拽排序、提醒 Snooze 等留到 P1。
- **UI 交互稿验收**：按 [mockup.html](mockup.html) 落地移动端 4 组 UI 改动，进入用户实机视觉验收。

---

## 进度

- [x] 完成 Schema、桌面端、移动端全量现状调研与差异盘点
- [x] 输出 P0 技术方案文档与可交互 UI 设计稿（[mockup.html](mockup.html)）
- [x] 确认设计稿与边界决策
- [x] 模块 1：移动端 Rust 后端 + IPC 契约对齐与底层修 Bug
- [x] 模块 2：移动端待办 UI、周期编辑与首页对齐
- [x] 模块 3：移动端日程 UI 对齐
- [x] 模块 4：移动端全局搜索、AI 工具与三语词典对齐
- [x] 类型检查、Rust/TS 单元测试验收（待用户真机视觉验收后进入收尾退役）

---

## 验证

- Rust 检查与单测：`cargo test --manifest-path apps/mobile/src-tauri/Cargo.toml --lib "database::"`（269 passed / 0 failed / 4 ignored）、`cargo fmt --check` 与 `cargo clippy`。
- 前端类型检查：`pnpm --dir apps/mobile exec tsc --noEmit`、`pnpm --dir apps/desktop exec tsc --noEmit` 均通过（0 错误）。
- 移动端前端单测：`pnpm --dir apps/mobile exec vitest run --config vitest.config.ts src/features/todo src/features/calendar src/features/search src/services/aiChat src/features/aiChat src/features/home`（26 个测试文件、122 条用例全部通过）。
- 文档检查：本任务文档的仓库内链接全部有效；全库 `pnpm check:docs` 因其他任务 `docs/tasks/todo-schedule-p1/README.md` 的 `mockup.html` 缺失而失败（3 处链接），另有存量 notes 超期警告。

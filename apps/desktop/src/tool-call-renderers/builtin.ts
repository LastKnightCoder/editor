import { registerInteractionRenderers } from "@tau/chat-ui";
import { registerToolCallRenderers } from "./registry";
import TodoToolRenderer from "./TodoToolRenderer";
import TodoOperationRenderer from "./TodoOperationRenderer";
import CalendarQueryRenderer from "./CalendarQueryRenderer";
import CalendarOperationRenderer from "./CalendarOperationRenderer";
import StructuredToolResultRenderer from "./StructuredToolResultRenderer";
import KnowledgeSearchRenderer from "./KnowledgeSearchRenderer";
import ContentEditProposalRenderer from "./ContentEditProposalRenderer";
import ContentQuestionRenderer from "./ContentQuestionRenderer";
import OpenAIImageResultRenderer from "./OpenAIImageResultRenderer";
import { OPENAI_IMAGE_RENDERER_KEY } from "@/tools/openaiImageTools";
import SubAgentResearchRenderer from "./SubAgentResearchRenderer";
import { SUBAGENT_RESEARCH_RENDERER_KEY } from "@/agent/subagentResearch";
import VLProductRenderer from "@/features/vibe-learning/views/VibeLearningView/chat/ProductCard";
import { VL_PRODUCT_RENDERER_KEY } from "@/features/vibe-learning/views/VibeLearningView/chat/productPayload";
import VLQueryToolRenderer from "@/features/vibe-learning/views/VibeLearningView/chat/QueryToolRenderer";
import AssistantTaskRenderer from "./AssistantTaskRenderer";
import QueryDatabaseToolRenderer from "./QueryDatabaseToolRenderer";
import DataTableOperationRenderer from "./DataTableOperationRenderer";
import FlashcardQueryRenderer from "./FlashcardQueryRenderer";
import FlashcardPracticeRenderer from "./FlashcardPracticeRenderer";
import FlashcardOperationRenderer from "./FlashcardOperationRenderer";
import {
  FLASHCARD_OPERATION_RENDERER_KEY,
  FLASHCARD_PRACTICE_RENDERER_KEY,
} from "@/mcp/providers/flashcard-tools";
import { TASK_READ_SCHEMAS, TASK_WRITE_SCHEMAS } from "@tau/shared/task-assistant";

export function initToolCallRenderers(): void {
  // ask-question 提问卡与浏览器扩展共用，实现在 @tau/chat-ui
  registerInteractionRenderers();
  const assistantNames = new Set([
    ...Object.keys(TASK_READ_SCHEMAS),
    ...Object.keys(TASK_WRITE_SCHEMAS),
  ]);
  registerToolCallRenderers(
    [
      {
        toolName: OPENAI_IMAGE_RENDERER_KEY,
        renderer: OpenAIImageResultRenderer,
      },
      {
        toolName: SUBAGENT_RESEARCH_RENDERER_KEY,
        renderer: SubAgentResearchRenderer,
      },
      {
        toolName: VL_PRODUCT_RENDERER_KEY,
        renderer: VLProductRenderer,
      },
      {
        toolName: "vibe_learning_query",
        renderer: VLQueryToolRenderer,
      },
      {
        toolName: "flashcard_query",
        renderer: FlashcardQueryRenderer,
      },
      {
        toolName: FLASHCARD_PRACTICE_RENDERER_KEY,
        renderer: FlashcardPracticeRenderer,
      },
      {
        toolName: "flashcard_prepare_practice",
        renderer: FlashcardPracticeRenderer,
      },
      {
        toolName: FLASHCARD_OPERATION_RENDERER_KEY,
        renderer: FlashcardOperationRenderer,
      },
      {
        toolName: "flashcard_manage",
        renderer: FlashcardOperationRenderer,
      },
      {
        toolName: "query_todos",
        renderer: TodoToolRenderer,
      },
      {
        toolName: "get_todo_dashboard",
        renderer: TodoToolRenderer,
      },
      {
        toolName: "get_todo_detail",
        renderer: TodoToolRenderer,
      },
      {
        toolName: "get_todo_recurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "get_todo_notes",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "get_todo_calendar_mappings",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "create_todo_group",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "update_todo_group",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "archive_todo_group",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "reorder_todo_groups",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "create_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "create_todo_relative",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "update_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "toggle_todo_complete",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "move_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "archive_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "delete_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "delete_todo_cascade",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "upsert_todo_recurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "delete_todo_recurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "complete_todo_occurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "uncomplete_todo_occurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "skip_todo_occurrence",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "attach_todo_note",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "create_and_attach_todo_note",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "detach_todo_note",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "reorder_todo_notes",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "update_todo_note_title_snapshot",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "create_todo_calendar_mapping",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "delete_todo_calendar_mapping",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "delete_todo_calendar_mappings_by_todo",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "sync_todo_item_to_calendar",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "remove_todo_item_from_calendar",
        renderer: TodoOperationRenderer,
      },
      {
        toolName: "get_calendar_dashboard",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "query_calendar_groups",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "get_calendar_group_detail",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "query_calendars",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "get_calendar_detail",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "query_calendar_events",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "get_calendar_event_detail",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "get_events_by_dates",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "get_events_by_date_range",
        renderer: CalendarQueryRenderer,
      },
      {
        toolName: "create_calendar_group",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "update_calendar_group",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "delete_calendar_group",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "create_calendar",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "update_calendar",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "archive_calendar",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "toggle_calendar_visibility",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "delete_calendar",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "merge_calendars",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "create_calendar_event",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "update_calendar_event",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "delete_calendar_event",
        renderer: CalendarOperationRenderer,
      },
      {
        toolName: "structured-tool-result",
        renderer: StructuredToolResultRenderer,
      },
      {
        toolName: "search_knowledge",
        renderer: KnowledgeSearchRenderer,
      },
      {
        toolName: "knowledge-search",
        renderer: KnowledgeSearchRenderer,
      },
      {
        toolName: "content-edit-proposal",
        renderer: ContentEditProposalRenderer,
      },
      {
        toolName: "apply_content_edit_operations",
        renderer: ContentEditProposalRenderer,
      },
      {
        toolName: "replace_content_by_text",
        renderer: ContentEditProposalRenderer,
      },
      {
        toolName: "rewrite_content_full",
        renderer: ContentEditProposalRenderer,
      },
      {
        toolName: "ask_about_content",
        renderer: ContentQuestionRenderer,
      },
      {
        toolName: "run_query_database",
        renderer: QueryDatabaseToolRenderer,
      },
      {
        toolName: "create_query_database",
        renderer: QueryDatabaseToolRenderer,
      },
      {
        toolName: "update_query_database",
        renderer: QueryDatabaseToolRenderer,
      },
      {
        toolName: "create_data_table",
        renderer: DataTableOperationRenderer,
      },
      {
        toolName: "upsert_data_table_rows",
        renderer: DataTableOperationRenderer,
      },
      {
        toolName: "add_data_table_columns",
        renderer: DataTableOperationRenderer,
      },
      {
        toolName: "delete_data_table_rows",
        renderer: DataTableOperationRenderer,
      },
      {
        toolName: "delete_data_table_columns",
        renderer: DataTableOperationRenderer,
      },
      {
        toolName: "delete_data_table",
        renderer: DataTableOperationRenderer,
      },
    ].filter(entry => !assistantNames.has(entry.toolName))
  );
  registerToolCallRenderers(
    [...assistantNames].map(toolName => ({
      toolName,
      renderer: AssistantTaskRenderer,
    }))
  );
}

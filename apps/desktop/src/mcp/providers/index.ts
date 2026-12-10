export { type MCPProviderDefinition } from "./types";

import { assistantMemoryToolsProvider } from "./assistant-memory-tools";
import { articleToolsProvider } from "./article-tools";
import { cardToolsProvider } from "./card-tools";
import { contentEditToolsProvider } from "./content-edit-tools";
import { contentLinkToolsProvider } from "./content-link-tools";
import { contextToolsProvider } from "./context-tools";
import { dataTableToolsProvider } from "./data-table-tools";
import { diaryToolsProvider } from "./diary-tools";
import { projectDocumentToolsProvider } from "./document-write-tools";
import { fetchToolsProvider } from "./fetch-tools";
import { filesystemToolsProvider } from "./filesystem-tools";
import { flashcardToolsProvider } from "./flashcard-tools";
import { mediaNoteToolsProvider } from "./media-note-tools";
import { openAIImageToolsProvider } from "./openai-image-tools";
import { pdfToolsProvider } from "./pdf-tools";
import { ebookToolsProvider } from "./ebook-tools";
import { pomodoroToolsProvider } from "./pomodoro-tools";
import { sqlQueryToolsProvider } from "./sql-query-tools";
import { taskAssistantToolsProvider } from "./task-assistant-tools";
import type { MCPProviderDefinition } from "./types";
import { whiteboardToolsProvider } from "./whiteboard-tools";

export const MCP_PROVIDERS: MCPProviderDefinition[] = [
  articleToolsProvider,
  cardToolsProvider,
  projectDocumentToolsProvider,
  diaryToolsProvider,
  pomodoroToolsProvider,
  flashcardToolsProvider,
  contentEditToolsProvider,
  contentLinkToolsProvider,
  contextToolsProvider,
  dataTableToolsProvider,
  pdfToolsProvider,
  ebookToolsProvider,
  mediaNoteToolsProvider,
  whiteboardToolsProvider,
  fetchToolsProvider,
  filesystemToolsProvider,
  openAIImageToolsProvider,
  sqlQueryToolsProvider,
  taskAssistantToolsProvider,
  assistantMemoryToolsProvider,
];

#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");
const schemaDir = path.join(rootDir, "packages/db-schema/schema");

const mainSegments = [
  "main/00_pragmas.sql",
  "main/00_meta.sql",
  "main/10_core.sql",
  "main/11_contract_definitions.sql",
  "main/11_content_contracts.sql",
  "main/13_content_blocks.sql",
  "main/14_content_history_versions.sql",
  "main/15_content_import_origins.sql",
  "main/12_whiteboard_documents.sql",
  "main/20_content.sql",
  "main/30_project.sql",
  "main/31_module_split.sql",
  "main/40_resource.sql",
  "main/50_learning.sql",
  "main/51_task_assistant.sql",
  "main/52_data_changes.sql",
  "main/53_document_task_changes.sql",
  "main/60_plugin.sql",
  "main/90_indexes.sql",
  "main/91_entity_identity_guards.sql",
  "main/92_linked_tags.sql",
];

const indexSegments = [
  "index/00_pragmas.sql",
  "index/10_fts.sql",
  "index/30_meta.sql",
  "index/40_knowledge_map.sql",
  "index/50_entity_refs.sql",
  "index/60_whiteboard_refs.sql",
  "index/70_content_sections.sql",
  "index/80_doc_tasks.sql",
  "index/90_data_table_entity_refs.sql",
  "index/95_data_table_rows_fts.sql",
];

function readSegment(relativePath) {
  const absolutePath = path.join(schemaDir, relativePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`缺少 SQL 分片文件: ${absolutePath}`);
  }
  const content = fs.readFileSync(absolutePath, "utf8").trim();
  if (!content) {
    throw new Error(`SQL 分片文件为空: ${absolutePath}`);
  }
  return content;
}

function buildBundle(headerComment, segments) {
  const blocks = segments.map(readSegment);
  return `${headerComment}\n\n${blocks.join("\n\n")}\n`;
}

function writeBundle(relativeOutputPath, content) {
  const outputPath = path.join(schemaDir, relativeOutputPath);
  fs.writeFileSync(outputPath, content, "utf8");
}

function main() {
  const mainBundle = buildBundle(
    "-- 统一数据库主库 schema（按域拆分后汇总）\n-- 请优先修改 schema/main/*.sql",
    mainSegments
  );
  const indexBundle = buildBundle(
    "-- 统一数据库索引库 schema（不包含 vec_documents，运行时动态创建）\n-- 请优先修改 schema/index/*.sql",
    indexSegments
  );

  writeBundle("main.sql", mainBundle);
  writeBundle("index.sql", indexBundle);

  console.log(
    `[schema-build] OK mainSegments=${mainSegments.length} indexSegments=${indexSegments.length}`
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

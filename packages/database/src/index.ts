import Database, { DatabaseRef } from "./Database";
import { PluginManager } from "./PluginManager";
import * as plugins from "./plugins";
import { createDatabaseStore } from "./DatabaseStore";
import { DatabaseContext, DatabaseStoreType } from "./DatabaseContext";
import * as hooks from "./hooks";
import { defineDatabaseExtension } from "./extensions";
import type { DatabaseExtension, DatabaseContributions, DatabaseFieldOverride } from "./extensions";
import type {
  CommandContext,
  DatabaseCommandApi,
  DatabaseCommandDefinition,
  DatabaseCommandsRuntime,
} from "./commands";
import { ViewRegistry } from "./views/ViewRegistry";
import { AggregateRegistry } from "./core/formula/aggregateRegistry";
import type { DatabaseAggregateDefinition } from "./core/formula/aggregateRegistry";
import type {
  DatabaseProps,
  DatabaseToolbarOptions,
  DatabaseConfig,
  ColumnDef,
  RowData,
  CellValue,
  CellPlugin,
  CellFilterContext,
  CellFilterDefinition,
  CellFilterValueEditorProps,
  FieldCapabilities,
  ValidationRule,
  DatabaseData,
  TableViewConfig,
  FilterGroup,
  DatabaseQuery,
  DatabaseCommand,
  DatabaseChange,
  RowChanges,
} from "./types";
import type {
  DatabaseViewComponentProps,
  DatabaseViewDefinition,
  RequiredColumnSpec,
  ViewOptionsPanelProps,
  ViewGroupingContext,
} from "./views/types";
import type { RowGroup } from "./core/projection";

export type {
  DatabaseProps,
  DatabaseToolbarOptions,
  DatabaseRef,
  DatabaseConfig,
  ColumnDef,
  RowData,
  CellValue,
  CellPlugin,
  CellFilterContext,
  CellFilterDefinition,
  CellFilterValueEditorProps,
  FieldCapabilities,
  ValidationRule,
  DatabaseData,
  DatabaseStoreType,
  DatabaseExtension,
  DatabaseContributions,
  DatabaseFieldOverride,
  TableViewConfig,
  FilterGroup,
  DatabaseQuery,
  DatabaseCommand,
  DatabaseChange,
  RowChanges,
  DatabaseViewComponentProps,
  DatabaseViewDefinition,
  RequiredColumnSpec,
  ViewOptionsPanelProps,
  ViewGroupingContext,
  RowGroup,
  CommandContext,
  DatabaseCommandApi,
  DatabaseCommandDefinition,
  DatabaseCommandsRuntime,
  DatabaseAggregateDefinition,
};

export {
  PluginManager,
  ViewRegistry,
  AggregateRegistry,
  plugins,
  createDatabaseStore,
  DatabaseContext,
  hooks,
  defineDatabaseExtension,
};

export default Database;
export { DatabaseHostContext, RowDetailCloseContext } from "./DatabaseHostContext";
export type * from "./DatabaseHostContext";
export { default as RowDetailModal } from "./components/RowDetailModal";
export { default as LinkPlugin } from "./plugins/LinkPlugin";
export type { DateValue, DatePluginConfig } from "./plugins/DatePlugin";
export type { DatabaseView, DatabaseViewType, SortRule } from "./types";
export { useDatabaseStore } from "./hooks";
export { default as Database } from "./Database";
export { normalizeUrl } from "./plugins/LinkPlugin/utils";
export type * from "./types";
export type { DatabaseRelationHost, RelationTarget } from "./RelationHostContext";
export type { RelatedTable, RelatedTables } from "./core/relations";
export {
  RELATION_TYPE,
  LOOKUP_TYPE,
  emptyRelated,
  primaryColumnOf,
  relationTargetIds,
} from "./core/relations";
export type {
  DatabaseDataTransferHost,
  ExportFormat,
  ExportRequest,
  ImportFile,
  ImportSheet,
} from "./DataTransferHostContext";
export {
  ImportNewDatabaseDialog,
  type ImportedDatabase,
} from "./components/DataTransfer/ImportNewDatabaseDialog";

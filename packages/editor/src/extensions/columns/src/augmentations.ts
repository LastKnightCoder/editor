import type { ColumnElement, ColumnsElement } from "./types";

declare module "@tau/editor/api" {
  interface ExtensionElementMap {
    columns: ColumnsElement;
    column: ColumnElement;
  }
}

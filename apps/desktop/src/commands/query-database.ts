import { invoke } from "@/electron";
import type {
  QueryDefinition,
  QueryDetailTarget,
  QueryReadPage,
  QueryReadRequest,
} from "@tau/shared/query-database";
import type { QueryDetail } from "./contracts/query-detail";

export const readQueryDetail = (target: QueryDetailTarget): Promise<QueryDetail> =>
  invoke("data-table-query:detail", target);

export const readQueryData = (request: QueryReadRequest): Promise<QueryReadPage> =>
  invoke("data-table-query:read", request);
export const updateQueryDefinition = (request: {
  tableId: number;
  definition: QueryDefinition;
  expectedRevision: number;
}): Promise<{ definition: QueryDefinition; revision: number }> =>
  invoke("data-table-query:update", request);

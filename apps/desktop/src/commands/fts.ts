import { invoke } from "../electron";
import { SearchParams, SearchResult } from "@/types";
import type { DatabaseRowSearchResult } from "@/types/search";

export const searchHybridContent = async (searchParams: SearchParams): Promise<SearchResult[]> => {
  return invoke("search-hybrid-content", searchParams);
};

export const searchDataTableRows = async (params: {
  keyword: string;
  limit?: number;
}): Promise<DatabaseRowSearchResult[]> => {
  return invoke("data-table:search-rows", params);
};

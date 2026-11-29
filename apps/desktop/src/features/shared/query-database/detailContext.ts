import { createContext } from "react";
import type { QueryResult } from "@tau/shared/query-database";

export const QueryDetailContext = createContext<QueryResult | undefined>(undefined);

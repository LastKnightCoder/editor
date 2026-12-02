import { useQuery, useQueryClient } from "@tanstack/react-query";
import { databaseQueryOptions, type DatabaseQueryOptions } from "@/services/database-query";
import type { DatabaseConnection } from "@/types/database-connection";
import { bindDatabaseCommands } from "@/services/command-context";

export function useDatabaseQuery<C extends object, T>(
  commands: C,
  connection: { databaseName: string; connectionId?: string },
  options: DatabaseQueryOptions<C, T>
) {
  const captured: DatabaseConnection = {
    ...connection,
    connectionId: connection.connectionId ?? "",
  };
  const client = useQueryClient();
  return useQuery(
    captured.connectionId
      ? databaseQueryOptions(client, captured, commands, options)
      : {
          ...options,
          queryFn: context => options.queryFn(bindDatabaseCommands(commands, connection), context),
        }
  );
}

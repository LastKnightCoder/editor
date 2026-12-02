import { createContentPublicationPolicy } from "@tau/database-replication/main/content-publication";
import { ContentDocumentStateTable } from "../tables/content-document-state";

export const contentPublicationPolicy = createContentPublicationPolicy((database, contentId) =>
  ContentDocumentStateTable.read(database, contentId)
);

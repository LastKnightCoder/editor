import {
  BookOpen,
  Feather,
  File,
  FileText,
  Layers,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import type { ContentLinkKind } from "./types";
import type { sharedDatabaseTranslator } from "../../i18n";

type SharedDatabaseT = typeof sharedDatabaseTranslator.t;

export const CONTENT_LINK_KIND_ICON: Record<ContentLinkKind, LucideIcon> = {
  card: Layers,
  article: FileText,
  project_item: File,
  white_board: Presentation,
  pdf: BookOpen,
  "diary-moment": Feather,
};

export function contentLinkKindLabel(t: SharedDatabaseT, kind: ContentLinkKind): string {
  switch (kind) {
    case "card":
      return t("contentLink.kind.card");
    case "article":
      return t("contentLink.kind.article");
    case "project_item":
      return t("contentLink.kind.project_item");
    case "white_board":
      return t("contentLink.kind.white_board");
    case "pdf":
      return t("contentLink.kind.pdf");
    case "diary-moment":
      return t("contentLink.kind.diary-moment");
  }
}

import type Database from "better-sqlite3";
import { basename, dirname, resolve, join } from "node:path";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import type { PiSessionView } from "./pi-session-port";
import ChatSessionTable from "./tables/chat-session";
import { canonicalSessionPath } from "./pi-session-access";
import { piEntriesToDesktopMessages } from "./pi-session-transcript";
import { transcriptOf } from "./pi-session-host-core";
import { piConversationKey } from "../../../shared/pi-session-context";

export function describePiSessionCatalog(
  database: Database.Database,
  sessionId: string,
  file: string,
  parentSession?: string
) {
  const catalog = ChatSessionTable.getById(database, sessionId);
  if (
    catalog &&
    canonicalSessionPath(join(dirname(file), catalog.sessionFile)) !== canonicalSessionPath(file)
  )
    throw new AgentProtocolError(
      "SESSION_ID_CONFLICT",
      "不同会话文件不能共用同一目录身份",
      "unknown"
    );
  const parentFile = parentSession
    ? canonicalSessionPath(resolve(dirname(file), parentSession))
    : undefined;
  const parent =
    !catalog && parentFile && dirname(parentFile) === dirname(canonicalSessionPath(file))
      ? ChatSessionTable.getByFile(database, basename(parentFile))
      : null;
  const scope = catalog?.scope ?? parent?.scope ?? "main-chat";
  const domainRef = catalog?.domainRef ?? parent?.domainRef ?? null;
  return {
    catalog,
    parent,
    scope,
    domainRef,
    chatScope: domainRef === null ? scope : `${scope}:${domainRef}`,
  };
}

/** Adopt a native file into its owning library without changing any other conversation. */
export function adoptPiSessionCatalog(
  database: Database.Database,
  library: string,
  session: Pick<PiSessionView, "sessionId" | "sessionFile" | "sessionManager">
) {
  const file = session.sessionFile;
  const header = session.sessionManager.getHeader();
  if (!file || !header || header.id !== session.sessionId)
    throw new AgentProtocolError("INVALID_SESSION_METADATA", "原生会话文件与身份不一致", "unknown");
  const name = basename(file);
  const cwd = session.sessionManager.getCwd();
  const messages = piEntriesToDesktopMessages(transcriptOf(session.sessionManager));
  const messageCount = messages.filter(message => message.role === "user").length;
  let changed = false;
  const row = database.transaction(() => {
    const descriptor = describePiSessionCatalog(
      database,
      session.sessionId,
      file,
      header.parentSession
    );
    const existing = descriptor.catalog;
    if (existing) {
      if (existing.cwd === cwd && existing.messageCount === messageCount) return existing;
      const updated = ChatSessionTable.update(database, existing.id, { cwd, messageCount });
      if (!updated)
        throw new AgentProtocolError("SESSION_CATALOG_CHANGED", "会话目录已变化", "unknown");
      changed = true;
      return updated;
    }
    const created = Date.parse(header.timestamp);
    if (!Number.isFinite(created))
      throw new AgentProtocolError("INVALID_SESSION_METADATA", "原生会话时间无效", "unknown");
    const info = session.sessionManager
      .getEntries()
      .findLast(entry => entry.type === "session_info");
    const title = info?.type === "session_info" ? (info.name ?? "") : "";
    changed = true;
    return ChatSessionTable.create(database, {
      id: session.sessionId,
      sessionFile: name,
      cwd,
      scope: descriptor.scope,
      domainRef: descriptor.domainRef,
      title,
      titleDirty: Boolean(title),
      messageCount,
      createTime: created,
    });
  })();
  const chatScope = row.domainRef === null ? row.scope : `${row.scope}:${row.domainRef}`;
  return {
    row,
    cwd,
    chatScope,
    changed,
    conversationKey: piConversationKey(library, row.scope, row.id),
  };
}

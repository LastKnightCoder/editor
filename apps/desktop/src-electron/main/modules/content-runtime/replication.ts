import type { ContentDatabase, ContentSessionRuntime } from ".";
import type { RuntimeSession } from "../collaboration/types";

/** 合入已安装状态时复用原会话及持久日志，未投影的本机输入仍在原结构上。 */
export async function refreshReplicaSession(
  runtime: ContentSessionRuntime,
  binding: ContentDatabase,
  session: RuntimeSession
): Promise<void> {
  const source = session.info.source;
  if (!source || session.info.mode !== "local" || session.info.frozen || session.info.leaving)
    return;
  const repository = runtime.storage.source(binding.db, binding.name, source.contentId);
  const head = repository.head();
  const checkpoint = repository.checkpoint();
  if (!head || !checkpoint || repository.shared()) return;
  const check = () => {
    runtime.databaseForEvent(binding);
    if (
      runtime.sessions.get(session.info.id) !== session ||
      session.info.source !== source ||
      session.info.frozen ||
      session.info.leaving ||
      repository.shared() ||
      head.createdAt !== source.contentCreatedAt ||
      head.documentId !== source.contentDocumentId ||
      head.librarySourceId !== source.librarySourceId ||
      repository.head()?.revision !== head.revision ||
      repository.checkpoint()?.hash !== checkpoint.hash ||
      checkpoint.projectionRevision !== head.revision
    )
      throw new Error("复制正文在合入期间已变化，原输入保留");
  };
  check();
  await runtime.contentUpdates().apply(
    session,
    {
      bytes: checkpoint.state.byteLength,
      build: async () => checkpoint.state,
      authoritative: true,
      history: false,
    },
    check
  );
  check();
  source.projectionRevision = head.revision ?? undefined;
  runtime.store.metadata(session.info);
}

export async function refreshReplicaContent(
  runtime: ContentSessionRuntime,
  binding: ContentDatabase
): Promise<void> {
  for (const session of runtime.sessions.values()) {
    const source = session.info.source;
    if (source && source.databaseName.replace(/\.db$/, "") === binding.name.replace(/\.db$/, ""))
      await refreshReplicaSession(runtime, binding, session);
  }
}

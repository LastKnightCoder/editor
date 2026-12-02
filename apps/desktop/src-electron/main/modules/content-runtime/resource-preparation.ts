import * as Y from "yjs";
import { prepareNodeResourceUpdate } from "@tau/collaboration";
import databaseModule from "../database";
import type { ContentSessionRuntime } from ".";
import type { RuntimeSession } from "../collaboration/types";
import { prepareLibraryResourceReference } from "./resource-reference";

export async function prepareReplicaResourceReference(
  runtime: Pick<ContentSessionRuntime, "assets">,
  session: RuntimeSession,
  reference: string,
  check: () => void,
  field = ""
) {
  const source = session.info.source;
  if (
    !source ||
    session.info.mode !== "local" ||
    !databaseModule.replicaIncludes(source.databaseName, "resource_blobs")
  )
    return reference;
  check();
  const db = databaseModule.getDatabase(source.databaseName);
  if (!db) throw new Error("资源所属资料库未连接");
  return prepareLibraryResourceReference(
    { db, name: source.databaseName },
    reference,
    value => runtime.assets.resolveLocalFile(value, session.info.id),
    check,
    field
  );
}

export async function prepareReplicaSessionResources(
  runtime: ContentSessionRuntime,
  session: RuntimeSession,
  check: () => void
) {
  const source = session.info.source;
  if (
    !source ||
    session.info.mode !== "local" ||
    !databaseModule.replicaIncludes(source.databaseName, "resource_blobs")
  )
    return;
  const database = databaseModule.getDatabase(source.databaseName);
  if (!database?.open) throw new Error("资源所属资料库未连接");
  const assertCurrent = () => {
    check();
    const db = databaseModule.getDatabase(source.databaseName);
    if (
      !db?.open ||
      db !== database ||
      runtime.sessions.get(session.info.id) !== session ||
      session.info.source !== source ||
      session.info.leaving
    )
      throw new Error("资源准备期间正文来源已变化，原输入保留");
  };
  await runtime.contentUpdates().apply(
    session,
    {
      bytes: Y.encodeStateAsUpdate(session.doc).byteLength,
      build: () =>
        prepareNodeResourceUpdate(
          Y.encodeStateAsUpdate(session.doc),
          (reference, field) =>
            prepareReplicaResourceReference(runtime, session, reference, assertCurrent, field),
          assertCurrent
        ),
      history: false,
    },
    assertCurrent
  );
}

export async function prepareReplicaCandidateResources(
  runtime: Pick<ContentSessionRuntime, "assets">,
  session: RuntimeSession,
  state: Uint8Array,
  check: () => void
) {
  const source = session.info.source;
  if (
    !source ||
    session.info.mode !== "local" ||
    !databaseModule.replicaIncludes(source.databaseName, "resource_blobs")
  )
    return null;
  const database = databaseModule.getDatabase(source.databaseName);
  const assertCurrent = () => {
    check();
    if (
      !database?.open ||
      databaseModule.getDatabase(source.databaseName) !== database ||
      session.info.source !== source ||
      session.info.leaving
    )
      throw new Error("资源准备期间正文来源已变化，原输入保留");
  };
  return prepareNodeResourceUpdate(
    state,
    (reference, field) =>
      prepareReplicaResourceReference(runtime, session, reference, assertCurrent, field),
    assertCurrent
  );
}

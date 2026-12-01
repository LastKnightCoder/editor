import type Database from "better-sqlite3";
import { contentSession } from "../collaboration/content-sessions";
import type { RuntimeSession } from "../collaboration/types";
import type { ContentSessionRuntime } from "../content-runtime";

type ShareContentRuntime = Pick<
  ContentSessionRuntime,
  "activeSession" | "freeze" | "project" | "unfreeze"
>;

export async function saveShareContent(
  db: Database.Database,
  session: RuntimeSession,
  runtime: ShareContentRuntime
): Promise<void> {
  const source = session.info.source;
  const check = () => {
    if (
      !db.open ||
      !source ||
      session.info.source !== source ||
      contentSession(db, source.contentId) !== session ||
      runtime.activeSession(session.info.id) !== session
    )
      throw new Error("文档在保存期间已变化，请重新打开分享");
  };
  check();
  await runtime.freeze(session);
  try {
    check();
    await runtime.project(session, check);
    // 已在进行的投影可能早于最后一批输入，需再确认一次保存。
    if (session.projectionDirty) await runtime.project(session, check);
    check();
    if (session.projectionDirty) throw new Error("正文仍有未保存的修改，请重试");
  } finally {
    if (runtime.activeSession(session.info.id) === session) runtime.unfreeze(session);
  }
}

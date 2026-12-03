import { comparePluginVersions } from "@tau/plugins/package";
import type { SubmissionStatus, SubmissionSupersession } from "../contracts";
import type { Env } from "./platform";

interface VersionRow {
  id: string;
  plugin_id: string;
  publisher_id: string;
  plugin_version: string;
  status: SubmissionStatus;
}
export interface ReviewState {
  revision: number;
  versions: VersionRow[];
}

/** 单次读取审核集合与其修订号，写入时校验同一修订，避免漏掉并发提交。 */
export async function readReviewState(
  env: Env,
  pluginId: string,
  owner: string
): Promise<ReviewState> {
  const rows = await env.DB.prepare(
    `SELECT COALESCE(r.revision,0) AS review_revision,s.id,s.plugin_id,s.publisher_id,s.plugin_version,s.status
      FROM plugins p LEFT JOIN plugin_review_revisions r ON r.plugin_id=p.id
      LEFT JOIN submissions s ON s.plugin_id=p.id AND s.publisher_id=p.publisher_id AND s.status IN ('pending_review','approved')
      WHERE p.id=? AND p.publisher_id=?`
  )
    .bind(pluginId, owner)
    .all<VersionRow & { review_revision: number }>();
  return {
    revision: rows.results[0]?.review_revision ?? 0,
    versions: rows.results.filter(row => row.id && row.plugin_version),
  };
}

export function supersedingVersion(
  state: ReviewState,
  version: string
): SubmissionSupersession | undefined {
  let newer: SubmissionSupersession | undefined;
  for (const row of state.versions)
    if (
      row.status === "approved" &&
      comparePluginVersions(row.plugin_version, version) > 0 &&
      (!newer || comparePluginVersions(row.plugin_version, newer.version) > 0)
    )
      newer = { submissionId: row.id, version: row.plugin_version };
  return newer;
}

export const REVIEW_REVISION =
  "COALESCE((SELECT revision FROM plugin_review_revisions WHERE plugin_id=?),0)=?";

export function supersedeCommand(env: Env, id: string, newerId: string, time: string) {
  return env.DB.prepare(
    `UPDATE submissions SET status='superseded',superseded_by=?,revision=revision+1,updated_at=?
      WHERE id=? AND status='pending_review' AND EXISTS(
        SELECT 1 FROM submissions newer WHERE newer.id=? AND newer.status='approved'
          AND newer.plugin_id=submissions.plugin_id AND newer.publisher_id=submissions.publisher_id)`
  ).bind(newerId, time, id, newerId);
}

/** 旧数据按当前批准记录补齐；不伪造审核决定，已处理的记录保持不变。 */
export async function reconcileSupersededSubmissions(env: Env) {
  const rows = await env.DB.prepare(
    `SELECT id,plugin_id,publisher_id,plugin_version,status FROM submissions s
      WHERE s.status IN ('pending_review','approved') AND s.plugin_version IS NOT NULL AND EXISTS(
        SELECT 1 FROM submissions pending WHERE pending.plugin_id=s.plugin_id
          AND pending.publisher_id=s.publisher_id AND pending.status='pending_review')`
  ).all<VersionRow>();
  const states = new Map<string, ReviewState>();
  for (const row of rows.results) {
    const key = `${row.publisher_id}:${row.plugin_id}`;
    const state = states.get(key) ?? { revision: 0, versions: [] };
    state.versions.push(row);
    states.set(key, state);
  }
  const commands = [];
  const time = new Date().toISOString();
  for (const state of states.values())
    for (const row of state.versions) {
      if (row.status !== "pending_review") continue;
      const newer = supersedingVersion(state, row.plugin_version);
      if (newer) commands.push(supersedeCommand(env, row.id, newer.submissionId, time));
    }
  for (let start = 0; start < commands.length; start += 100)
    await env.DB.batch(commands.slice(start, start + 100));
}

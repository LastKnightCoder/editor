import type { PerfIncident } from "../../../shared/perf-diagnostics";

export const incidentKey = (incident: Pick<PerfIncident, "sessionId" | "id">) =>
  `${incident.sessionId}:${incident.id}`;

export function incidentIndex(incident: PerfIncident) {
  return {
    id: incident.id,
    sessionId: incident.sessionId,
    startedAt: incident.startedAt,
    status: incident.status,
    reasons: incident.reasons,
    appVersion: incident.environment?.appVersion,
    cpuStatus: incident.cpu?.status,
    cpuReason: incident.cpu?.reason,
    hasCpuProfile: !!incident.cpu?.profile,
    sampledMs: incident.cpu?.summary?.sampledMs,
    graphicsStatus: incident.graphics?.status,
    graphicsReason: incident.graphics?.reason,
    media: incident.media?.sessions
      .filter(row => row.captureReason)
      .map(row => ({
        playbackId: row.playbackId,
        generation: row.generation,
        assessment: row.assessment,
        findings: row.findings,
      })),
  };
}

/** 最新现场与最近一份有效调用栈优先，避免三个跳过片段挤掉所有可分析证据。 */
export function selectPerfIncidents(
  incidents: readonly PerfIncident[],
  sessionId: string,
  maxBytes = 4 * 1024 * 1024
) {
  const recent = [...new Map(incidents.map(row => [incidentKey(row), row])).values()].sort(
    (a, b) => b.startedAt - a.startedAt
  );
  const profiled =
    recent.find(
      row => row.sessionId === sessionId && row.cpu?.status === "complete" && row.cpu.profile
    ) ?? recent.find(row => row.cpu?.status === "complete" && row.cpu.profile);
  const graphics =
    recent.find(
      row =>
        row.sessionId === sessionId &&
        row.graphics?.status === "complete" &&
        row.graphics.stages?.length
    ) ?? recent.find(row => row.graphics?.status === "complete" && row.graphics.stages?.length);
  const media = recent.find(row => row.media?.sessions.some(session => session.captureReason));
  const ordered = [...new Set([recent[0], media, profiled, graphics, ...recent])].filter(
    (row): row is PerfIncident => !!row
  );
  const selected: PerfIncident[] = [];
  let bytes = 0;
  for (const row of ordered) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (selected.length < 3 && bytes + size <= maxBytes) {
      selected.push(row);
      bytes += size;
    }
  }
  return selected.sort((a, b) => b.startedAt - a.startedAt);
}

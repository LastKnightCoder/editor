import type { PerfEvent, PerfIncident } from "../../../shared/perf-diagnostics";

export const incidentKey = (incident: Pick<PerfIncident, "sessionId" | "id">) =>
  `${incident.sessionId}:${incident.id}`;

function maxUiBlockedMs(incident: Pick<PerfIncident, "events" | "startedAt">) {
  let maximum: number | undefined;
  for (const event of incident.events)
    if (
      ["event-loop", "longtask", "interaction", "frame"].includes(event.kind) &&
      event.receivedAt >= incident.startedAt &&
      event.ms !== undefined
    )
      maximum = Math.max(maximum ?? 0, event.ms);
  return maximum;
}

export function perfEventSeverity(event: Pick<PerfEvent, "kind" | "ms">) {
  if (event.kind === "unresponsive" || event.kind === "exception") return 2;
  return ["event-loop", "longtask", "interaction", "frame"].includes(event.kind) &&
    (event.ms ?? 0) >= 5000
    ? 1
    : 0;
}

export function incidentSeverity(incident: Pick<PerfIncident, "events" | "reasons" | "startedAt">) {
  if (
    incident.reasons.some(row =>
      ["window-unresponsive", "exception", "react-loop"].includes(row.reason)
    )
  )
    return 2;
  return (maxUiBlockedMs(incident) ?? 0) >= 5000 ? 1 : 0;
}

export const comparePerfIncidents = (a: PerfIncident, b: PerfIncident) =>
  incidentSeverity(b) - incidentSeverity(a) || b.startedAt - a.startedAt;

export function incidentIndex(incident: PerfIncident) {
  return {
    id: incident.id,
    sessionId: incident.sessionId,
    startedAt: incident.startedAt,
    status: incident.status,
    reasons: incident.reasons,
    maxUiBlockedMs: maxUiBlockedMs(incident),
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

/** 严重现场先于近期短卡顿，其余名额兼顾最新现场与有效采样。 */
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
  const severe = recent.filter(row => incidentSeverity(row) > 0).sort(comparePerfIncidents);
  const ordered = [...new Set([...severe, recent[0], media, profiled, graphics, ...recent])].filter(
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

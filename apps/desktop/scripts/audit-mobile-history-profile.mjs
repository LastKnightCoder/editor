import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
const require = createRequire(resolve("apps/desktop/package.json")),
  DB = require("better-sqlite3"),
  Y = require("yjs");
const info = JSON.parse(
  readFileSync(
    process.argv[2] ?? "output/replica-business/mobile-content-browser-latest.json",
    "utf8"
  )
);
assert.equal(info.historyProfileIncluded, true);
assert(info.archivedBaselineVersions > 0);
assert.equal(info.allExpectedHistoryOperationsPrepared, true);
assert.equal(info.desktopOperations.length, info.writes + 1);
assert.equal(new Set(info.desktopOperations).size, info.desktopOperations.length);
assert(info.nativeOperations.length > 0);

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
assert.equal(hash(readFileSync(info.sourceFile)), info.sourceHash);
const canonical = value =>
  value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value)
      ? "[" + value.map(canonical).join(",") + "]"
      : "{" +
        Object.keys(value)
          .sort()
          .map(key => JSON.stringify(key) + ":" + canonical(value[key]))
          .join(",") +
        "}";
const decode = row => {
  if (row.state === null) return null;
  if (row.payload_codec === "raw") return row.state;
  assert.equal(row.payload_codec, "gzip-v1");
  assert(row.state.length >= 54);
  const length = row.state.readUInt32LE(0);
  assert(length > 0 && length <= 8388608);
  const raw = gunzipSync(row.state.subarray(36), { maxOutputLength: length });
  assert.equal(raw.length, length);
  assert.equal(hash(raw), row.state.subarray(4, 36).toString("hex"));
  return raw;
};
const names = ["final-native", "desktop", "full"],
  peers = names.map(
    name => new DB(join(info.directory, name + ".db"), { readonly: true, fileMustExist: true })
  ),
  baseline = new DB(join(info.directory, "baseline.db"), { readonly: true, fileMustExist: true });
const originalVersions = baseline.prepare("SELECT * FROM content_history_versions").all(),
  originalSets = baseline.prepare("SELECT * FROM content_history_resources").all();
assert.equal(originalVersions.length, info.archivedBaselineVersions);
let historiesReplayed = 0,
  addedHistoriesReplayed = 0,
  originalRowsChecked = 0;
const headCoverage = [],
  operationCoverage = [],
  originalIds = new Set(originalVersions.map(row => row.id)),
  expectedOperations = [...new Set([...info.desktopOperations, ...info.nativeOperations])];
const immutableTables = ["content_history_versions", "content_history_resources", "resource_blobs"],
  immutableOriginalRows = immutableTables.reduce(
    (count, table) => count + baseline.prepare(`SELECT count(*) FROM ${table}`).pluck().get(),
    0
  ),
  immutableOriginalRefs = new Set(
    baseline
      .prepare("SELECT table_name,global_key,birth FROM replica_identity")
      .all()
      .filter(row => immutableTables.includes(row.table_name))
      .map(row => JSON.stringify([row.table_name, row.global_key, row.birth]))
  );
assert.equal(immutableOriginalRefs.size, immutableOriginalRows);
const mutationCounts = {};
let incrementalEvents = 0,
  eventPayloadBytes = 0;
try {
  for (const row of peers[0].prepare("SELECT payload FROM replica_events").iterate()) {
    incrementalEvents++;
    eventPayloadBytes += row.payload.length;
    const event = JSON.parse(row.payload.toString("utf8"));
    for (const mutation of event.mutations) {
      mutationCounts[mutation.row.table] = (mutationCounts[mutation.row.table] ?? 0) + 1;
      assert(
        !immutableOriginalRefs.has(
          JSON.stringify([mutation.row.table, mutation.row.key, mutation.row.birth])
        ),
        "unchanged baseline row was re-published"
      );
    }
  }
  assert(incrementalEvents > 0);
  const nativeHistory = new DB(join(info.directory, "history-cache.db"), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    assert.deepEqual(
      nativeHistory
        .prepare(
          "SELECT operation_id FROM local_content_history WHERE json_extract(metadata,'$.kind')!='baseline' ORDER BY operation_id"
        )
        .pluck()
        .all(),
      [...info.nativeOperations].sort()
    );
  } finally {
    nativeHistory.close();
  }
  assert.equal(info.nativeOperations.length, info.writes);
  assert.equal(info.nativeOperationStates.length, info.writes);
  assert.equal(new Set(info.nativeOperations).size, info.writes);
  for (const [index, db] of peers.entries()) {
    for (const old of originalVersions) {
      const current = db.prepare("SELECT * FROM content_history_versions WHERE id=?").get(old.id);
      assert(current);
      for (const key of Object.keys(old)) {
        if (["sequence", "payload_codec", "state"].includes(key)) continue;
        assert.deepEqual(current[key], old[key]);
      }
      assert.deepEqual(decode(current), decode(old));
      originalRowsChecked++;
    }
    for (const old of originalSets)
      assert.deepEqual(
        db
          .prepare("SELECT * FROM content_history_resources WHERE version_id=?")
          .get(old.version_id),
        old
      );
    const versions = new Map(
        db
          .prepare("SELECT * FROM content_history_versions")
          .all()
          .map(row => [row.id, row])
      ),
      sets = new Map(
        db
          .prepare("SELECT version_id,data FROM content_history_resources")
          .all()
          .map(row => [row.version_id, JSON.parse(row.data)])
      );
    for (const version of versions.values()) {
      const set = sets.get(version.id);
      assert(set);
      const raw = decode(version),
        header = Buffer.from(
          canonical([
            version.id,
            version.document_id,
            version.version_key,
            version.previous_id,
            version.target_id,
            version.checkpoint,
            version.metadata,
            version.retired,
          ])
        );
      assert.equal(hash(raw ? Buffer.concat([header, raw]) : header), set.payloadHash);
      for (const id of set.resources)
        assert(db.prepare("SELECT 1 FROM resource_blobs WHERE id=?").get(id));
      if (raw === null) {
        assert.equal(version.retired, 1);
        assert.equal(set.stateHash, null);
        continue;
      }
      const chain = [],
        seen = new Set();
      let current = version;
      for (;;) {
        assert(current && !seen.has(current.id));
        assert.equal(current.document_id, version.document_id);
        seen.add(current.id);
        chain.push(current);
        if (current.checkpoint) break;
        current = versions.get(current.previous_id);
      }
      const doc = new Y.Doc({ gc: false });
      try {
        for (const part of chain.reverse()) Y.applyUpdate(doc, decode(part));
        assert.equal(doc.store.pendingStructs, null);
        assert.equal(doc.store.pendingDs, null);
        assert.equal(doc.getMap("meta").get("documentId"), version.document_id);
        assert.equal(hash(Y.encodeStateAsUpdate(doc)), set.stateHash);
      } finally {
        doc.destroy();
      }
      historiesReplayed++;
      if (!originalIds.has(version.id)) addedHistoriesReplayed++;
    }
    for (const operation of expectedOperations)
      assert.equal(
        db
          .prepare(
            "SELECT count(*) FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE json_extract(v.metadata,'$.operationId')=? OR json_extract(v.metadata,'$.groupOperationId')=?"
          )
          .pluck()
          .get(operation, operation),
        1
      );
    for (const expected of info.nativeOperationStates)
      assert.equal(
        db
          .prepare(
            "SELECT json_extract(r.data,'$.stateHash') FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=? AND json_extract(v.metadata,'$.operationId')=?"
          )
          .pluck()
          .get(expected.documentId, expected.operationId),
        expected.stateHash
      );
    operationCoverage.push({
      peer: names[index],
      expectedOperations: expectedOperations.length,
      eachOperationHasExactlyOneArchiveAndResourceProof: true,
    });
    for (const [documentIndex, document] of info.documents.entries()) {
      const current = db
        .prepare(
          "SELECT d.content_id,s.state FROM content_documents d JOIN content_document_states s USING(content_id) WHERE d.document_id=?"
        )
        .get(document);
      assert(current);
      const doc = new Y.Doc({ gc: false });
      try {
        Y.applyUpdate(doc, current.state);
        const title = doc.getText("title").toString();
        for (let round = 0; round < info.rounds; round++)
          if (round % info.documents.length === documentIndex)
            assert(title.includes(`标题-${round} `));
        for (const article of db
          .prepare("SELECT title FROM articles WHERE content_id=?")
          .all(current.content_id))
          assert.equal(article.title, title);
      } finally {
        doc.destroy();
      }
    }
    const missing = db
      .prepare(
        "SELECT count(*) FROM content_document_states s JOIN content_documents d USING(content_id) WHERE NOT EXISTS(SELECT 1 FROM content_history_versions v JOIN content_history_resources r ON r.version_id=v.id WHERE v.document_id=d.document_id AND json_extract(r.data,'$.stateHash')=s.state_hash)"
      )
      .pluck()
      .get();
    headCoverage.push({ peer: names[index], headsWithoutSingleArchivedStateProof: missing });
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(db.pragma("foreign_key_check"), []);
  }
  assert(addedHistoriesReplayed > 0);
  const report = {
    directory: info.directory,
    sourceFile: info.sourceFile,
    sourceHash: info.sourceHash,
    historyProfileIncluded: true,
    archivedBaselineVersions: info.archivedBaselineVersions,
    peers: names.length,
    originalRowsChecked,
    historiesReplayed,
    addedHistoriesReplayed,
    desktopOperations: info.desktopOperations.length,
    nativeOperations: info.nativeOperations.length,
    operationCoverage,
    incremental: {
      events: incrementalEvents,
      eventPayloadBytes,
      mutationCounts,
      unchangedBaselineRowsNotRepublished: immutableOriginalRows,
    },
    allExpectedHistoryOperationsPrepared: true,
    allHistoryPayloadAndReplayProofsRecomputed: true,
    originalHistoricalRowsRetainedAcrossAllPeers: true,
    allConcurrentTitlePrefixesKept: true,
    articleTitlesMatchDocumentAuthority: true,
    headCoverage,
    scope:
      "actual desktop journals and native mobile operation history are automatically archived, resource-proved, incrementally synchronized and independently replayed through production browser worker and Rust ports; ordinary activation and full-library scope remain gated",
    fullObjectiveComplete: false,
  };
  writeFileSync(
    process.argv[3] ?? join(info.directory, "history-profile-audit.json"),
    JSON.stringify(report, null, 2)
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  baseline.close();
  peers.forEach(db => db.close());
}

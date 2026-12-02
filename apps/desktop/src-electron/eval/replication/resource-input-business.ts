import { expect } from "vitest";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import type { ContentNode } from "@tau/collaboration";
import { canonicalJson, resourceReferenceId } from "@tau/db-schema/replication";
import { collectContentResources, mapContentResources } from "@tau/db-schema/content-resources";
import ContentTable from "../../main/modules/tables/content";
import { HistoryResourceSets } from "../../main/modules/content-runtime/history-resources";
import { LibraryHistory } from "../../main/modules/content-runtime/library-history";
import { readNodeDocument } from "@tau/collaboration";
import type { ResourceRuntimeHost } from "./content-resource-fixture";
import { resourceInputFixture } from "./resource-input-fixture";

export async function realColdResourceWorkload(
  host: ResourceRuntimeHost,
  cleanup: (() => void | Promise<void>)[],
  peers: Awaited<ReturnType<ReturnType<typeof resourceInputFixture>["peer"]>>[],
  samples: { document: string; originalId: number }[]
) {
  const leader = peers[0];
  if (!leader) throw new Error("real cold leader missing");
  const fixture = resourceInputFixture(host, cleanup),
    expected = new Map<string, { document: string; references: Map<string, string> }>();
  let rollbacks = 0,
    writes = 0;
  const baselines = new Map<
    string,
    { content: ContentNode[]; original: Map<string, string>; bytes: Buffer }
  >();
  for (const side of peers) {
    await side.sync.stop();
    for (const sample of samples)
      await fixture.prepareAndClose(side, fixture.localContent(side, sample.document));
  }
  for (const sample of samples) {
    const first = peers[0];
    if (!first) throw new Error("real cold source missing");
    const stored = fixture.stored(first, fixture.localContent(first, sample.document)),
      declarations = Object.fromEntries(
        Object.values(stored.contracts).map(contract => [contract.type, contract.resources])
      ),
      refs = collectContentResources(stored.content, declarations).filter(ref =>
        ref.url.startsWith("tau-resource:")
      );
    const reference = refs[0]?.url;
    if (!reference) throw new Error("real cold resource missing");
    const file = await first.files.resolve(reference);
    if (!file) throw new Error("real cold original bytes missing");
    const original = new Map<string, string>();
    for (const ref of refs) {
      const local = await first.files.resolve(ref.url);
      if (!local) throw new Error("real cold file missing");
      original.set(ref.url, fixture.hash(readFileSync(local)));
    }
    baselines.set(sample.document, {
      content: structuredClone(stored.content),
      original,
      bytes: readFileSync(file),
    });
  }
  const text = (nodes: ContentNode[], map: (value: string) => string): boolean => {
    for (const node of nodes) {
      if (typeof node.text === "string" && node.text.trim()) {
        node.text = map(node.text);
        return true;
      }
      if (node.children && text(node.children, map)) return true;
    }
    return false;
  };
  for (let round = 0; round < 12; round++)
    for (const [actor, side] of peers.entries())
      for (const sample of samples) {
        host.directory = side.directory;
        const base = baselines.get(sample.document);
        if (!base) throw new Error("real baseline missing");
        const contentId = fixture.localContent(side, sample.document),
          current = fixture.stored(side, contentId),
          declarations = Object.fromEntries(
            Object.values(current.contracts).map(contract => [contract.type, contract.resources])
          ),
          target = collectContentResources(current.content, declarations).find(ref =>
            ref.url.startsWith("tau-resource:")
          )?.url;
        if (!target) throw new Error("real target missing");
        const file = join(side.directory, "resources", `真实同路径-${sample.originalId}.bin`),
          bytes = Buffer.concat([base.bytes, Buffer.from(`real-cold:${actor}:${round}`)]);
        writeFileSync(file, bytes);
        const content = mapContentResources(
            structuredClone(current.content),
            declarations,
            reference => (reference === target ? file : undefined)
          ),
          mark = `[实际冷写${actor}:${round}]`;
        if (!text(content, value => value + mark)) throw new Error("real text missing");
        const value = {
          content: content as import("slate").Descendant[],
          contracts: current.contracts,
          expectedRevision: current.revision,
        };
        if (sample === samples[0] && round % 5 === 0) {
          const before = fixture.stored(side, contentId),
            history = side.db
              .prepare("SELECT * FROM document_history_entries ORDER BY document_id,sequence")
              .all();
          side.db.exec(
            "CREATE TEMP TRIGGER fail_real_cold AFTER UPDATE ON contents BEGIN SELECT RAISE(ABORT,'real cold rollback');END"
          );
          try {
            await expect(ContentTable.writeContent(side.db, contentId, value)).rejects.toThrow(
              "real cold rollback"
            );
            rollbacks++;
          } finally {
            side.db.exec("DROP TRIGGER fail_real_cold");
          }
          expect(fixture.stored(side, contentId)).toEqual(before);
          expect(
            side.db
              .prepare("SELECT * FROM document_history_entries ORDER BY document_id,sequence")
              .all()
          ).toEqual(history);
        }
        await ContentTable.writeContent(side.db, contentId, value);
        writes++;
        await fixture.prepareAndClose(side, contentId);
        const saved = fixture.stored(side, contentId),
          references = new Map<string, string>();
        for (const ref of collectContentResources(saved.content, declarations)) {
          if (!ref.url.startsWith("tau-resource:")) continue;
          const local = await side.files.resolve(ref.url);
          if (!local) throw new Error("real accepted file missing");
          references.set(ref.url, fixture.hash(readFileSync(local)));
        }
        const version = side.db
          .prepare(
            "SELECT id FROM content_history_versions WHERE document_id=? AND json_extract(metadata,'$.kind')='edit' ORDER BY sequence DESC LIMIT 1"
          )
          .pluck()
          .get(sample.document);
        if (typeof version !== "string") throw new Error("real version missing");
        expected.set(version, { document: sample.document, references });
        await setImmediate();
      }
  for (const side of peers) await side.sync.start();
  for (let pass = 0; pass < 24; pass++) {
    for (const side of peers) await side.sync.flush();
    if (
      peers.every(
        side => side.sync.status.phase === "idle" && side.sync.status.resources?.pending === 0
      )
    )
      break;
  }
  for (const side of peers) {
    expect(canonicalJson(side.store.logicalRows())).toBe(canonicalJson(leader.store.logicalRows()));
    for (const [version, sample] of expected) {
      const set = new HistoryResourceSets(side.db).verify(version);
      expect(set.unresolved).toEqual([]);
      expect(set.resources).toEqual([...sample.references.keys()].map(resourceReferenceId).sort());
      const seq = side.db
          .prepare("SELECT sequence FROM content_history_versions WHERE id=?")
          .pluck()
          .get(version),
        doc = new LibraryHistory(side.db).replay(sample.document, Number(seq));
      try {
        expect(
          collectContentResources(
            readNodeDocument(doc).content,
            Object.fromEntries(
              Object.values(
                fixture.stored(side, fixture.localContent(side, sample.document)).contracts
              ).map(c => [c.type, c.resources])
            )
          )
            .filter(ref => ref.url.startsWith("tau-resource:"))
            .map(ref => ref.url)
            .sort()
        ).toEqual([...sample.references.keys()].sort());
      } finally {
        doc.destroy();
      }
      for (const [reference, digest] of sample.references) {
        const file = await side.files.resolve(reference);
        if (!file) throw new Error("real historical file lost");
        expect(fixture.hash(readFileSync(file))).toBe(digest);
      }
    }
    for (const sample of samples) {
      const current = fixture.stored(side, fixture.localContent(side, sample.document)),
        serialized = JSON.stringify(current.content);
      for (let actor = 0; actor < peers.length; actor++)
        for (let round = 0; round < 12; round++)
          expect(serialized.split(`[实际冷写${actor}:${round}]`).length - 1).toBe(1);
      const restored = JSON.parse(serialized.replace(/\[实际冷写\d+:\d+\]/g, "")) as ContentNode[],
        base = baselines.get(sample.document);
      if (!base) throw new Error("baseline missing");
      const declarations = Object.fromEntries(
          Object.values(current.contracts).map(c => [c.type, c.resources])
        ),
        firstOriginal = base.original.keys().next().value;
      const mapped = mapContentResources(restored, declarations, reference =>
        base.original.has(reference) ? undefined : firstOriginal
      );
      expect(mapped).toEqual(base.content);
    }
    expect(side.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(side.db.pragma("foreign_key_check")).toEqual([]);
  }
  return {
    writes,
    rollbacks,
    historicalVersions: expected.size,
    originalDocuments: samples.map(sample => sample.originalId),
  };
}

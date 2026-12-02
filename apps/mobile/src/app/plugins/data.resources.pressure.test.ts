// @vitest-environment node
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import {
  base64ToBytes,
  readNodeDocument,
  readDocumentIdentity,
  type ContentNode,
} from "@tau/collaboration";
import {
  prepareContentContract,
  type ContentContractDictionary,
} from "@tau/db-schema/content-contracts";
import { definePlugin, type PluginContext } from "@tau/plugins";
import { PluginHost, createMemoryStorage } from "@tau/plugins/host";
import { PluginPermissionBroker } from "@tau/plugins/permission-host";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { nativeResourcePort } from "../../../../desktop/src-electron/eval/replication/native-resource-port";
import { createMobileData } from "./data";
import {
  ContentSaveSnapshot,
  normalizeContentStateRead,
  type ContentStateReadResponse,
} from "../../services/content-document-state";
import type { ContentDetailResponse } from "../../types";

const hash = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
it.runIf(process.env.TAU_MOBILE_PLUGIN_RESOURCE_PRESSURE === "1")(
  "插件真实正文在资源失败、会话换代、原生冷写回滚和丢确认后逐版保持原件",
  async () => {
    const prior = JSON.parse(
        readFileSync(
          resolve("../../output/replica-business/mobile-resource-input-latest.json"),
          "utf8"
        )
      ) as { directory: string; samples: { id: number; states: { content: ContentNode[] }[] }[] },
      sourceFile = join(prior.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile)),
      source = new DatabaseSync(sourceFile, { readOnly: true }),
      directory = resolve("../../output/replica-business/mobile-plugin-resources", randomUUID());
    mkdirSync(join(directory, "resources"), { recursive: true });
    const db = new DatabaseSync(join(directory, "main.db"));
    db.exec(schema);
    db.exec(
      "PRAGMA foreign_keys=ON;INSERT INTO library_identity VALUES(1,'library','base',NULL,1);INSERT INTO schema_meta VALUES('local_generation','generation',1)"
    );
    for (const row of source.prepare("SELECT id,manifest FROM resource_blobs").all())
      db.prepare("INSERT INTO resource_blobs VALUES(?,?)").run(row.id, row.manifest);
    const rawContracts = source
        .prepare("SELECT hash AS id,definition AS contract FROM content_contract_definitions")
        .all(),
      contracts: ContentContractDictionary = Object.fromEntries(
        rawContracts.map(row => [String(row.id), JSON.parse(String(row.contract))])
      );
    const image = await prepareContentContract("fixture.plugin-image", {
        type: "image",
        dataVersion: 1,
        kind: "block",
        isVoid: true,
        resources: [{ path: "url", kind: "image" }],
      }),
      dictionary = { ...contracts, [image.id]: image.contract };
    let token = "plugin-initial";
    const port = nativeResourcePort(directory, join(directory, "native.log"), {
      test: "replica_resource_files::tests::native_resource_ports",
      environment: { TAU_NATIVE_RESOURCE_DIRECTORY: directory, TAU_NATIVE_PLUGIN_TOKEN: token },
      marker: "TAU_NATIVE_RESOURCE_REPLY:",
    });
    let lost = false,
      imports = 0,
      writes = 0,
      rollbacks = 0,
      importRollbacks = 0,
      ackLosses = 0,
      renewals = 0,
      reopens = 0;
    const records: { reference: string; hash: string }[] = [],
      samples: {
        id: number;
        ref: string;
        documentId: string;
        states: { hash: string; content: ContentNode[] }[];
      }[] = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      const request = args as {
        token: string;
        database: string;
        pluginId: string;
        reference: string;
        request: { method: string; ref?: string };
      };
      if (command === "plugin_library_resource") {
        const reference = await port.request<string>({ action: "pluginImport", ...request });
        imports++;
        if (!request.reference.startsWith("tau-resource:"))
          records.push({ reference, hash: hash(readFileSync(request.reference)) });
        return reference;
      }
      if (command === "plugin_data_read")
        return port.request({ action: "pluginRead", ...request, ref: request.request.ref });
      if (command === "plugin_data_write") {
        const result = await port.request({ action: "pluginWrite", ...request });
        writes++;
        if (lost) {
          lost = false;
          ackLosses++;
          throw new Error("plugin commit receipt lost");
        }
        return result;
      }
      throw new Error(`unexpected plugin pressure boundary ${command}`);
    });
    const session = async () => {
      const data = createMobileData(
          "fixture.db",
          token,
          () => undefined,
          async () => undefined
        ),
        host = new PluginHost({
          workspaceId: "fixture.db",
          storage: createMemoryStorage(),
          data,
          permissions: new PluginPermissionBroker(
            { read: async () => ({}), write: async () => undefined },
            () => true
          ),
        });
      let context: PluginContext | undefined;
      host.registerTrusted(
        definePlugin({
          id: "test.resource-stress",
          name: "Resource fixture",
          version: "1",
          create: () => ({
            activate(value) {
              context = value;
            },
          }),
        })
      );
      await host.enable("test.resource-stress");
      if (!context) throw new Error("actual plugin context not activated");
      return { data, host, plugin: context };
    };
    let { data, host, plugin } = await session();
    try {
      for (let index = 0; index < 6; index++) {
        const actual = prior.samples[index % prior.samples.length]?.states.at(-1)?.content;
        if (!actual) throw new Error("actual body absent");
        const path = join(directory, "resources", `plugin-${index}.bin`);
        writeFileSync(path, Buffer.alloc(64 * 1024 + index, index));
        const nodes = [
            ...structuredClone(actual),
            {
              type: "image",
              tauContract: image.id,
              url: path,
              children: [{ type: "formatted", text: "" }],
            },
          ] as ContentNode[],
          entity = index % 2 ? "article" : "card";
        const created = (await data.create(plugin, entity, {
          title: `plugin ${index}`,
          content: { nodes: nodes as never, contracts: dictionary },
        })) as { contentRef: string };
        const ref = created.contentRef;
        if (!ref) throw new Error("created body reference absent");
        const native = await port.request<{
          detail: ContentDetailResponse;
          state: ContentStateReadResponse | null;
        }>({ action: "readContent", id: Number(ref.split(":")[0]) });
        samples.push({
          id: native.detail.contentId,
          ref,
          documentId: native.detail.documentId ?? "",
          states: [],
        });
      }
      for (let round = 0; round < 24; round++) {
        for (const [index, sample] of samples.entries()) {
          const head = await data.readContent(plugin, sample.ref, "nodes");
          if (!head) throw new Error("body absent");
          const nodes = structuredClone(head.snapshot.nodes ?? []) as ContentNode[],
            image = nodes.at(-1);
          if (!image) throw new Error("attachment node absent");
          const path = join(directory, "resources", `plugin-${index}.bin`);
          image.url = path;
          writeFileSync(
            path,
            Buffer.concat([
              Buffer.alloc(64 * 1024, index),
              Buffer.from(`[plugin:${round}:${index}]`),
            ])
          );
          const action = {
            op: "replaceAll" as const,
            content: { nodes: nodes as never, contracts: dictionary },
          };
          if (round % 8 === 0) {
            await port.request({ action: "fail" });
            await expect(
              data.editContent(plugin, sample.ref, action, head.snapshot.revision)
            ).rejects.toThrow("native resource receipt fault");
            await port.request({ action: "resume" });
            importRollbacks++;
          }
          if (round % 6 === 0) {
            await port.request({ action: "failContent" });
            await expect(
              data.editContent(plugin, sample.ref, action, head.snapshot.revision)
            ).rejects.toThrow("native content fault");
            await port.request({ action: "resumeContent" });
            expect((await data.readContent(plugin, sample.ref, "nodes"))?.snapshot.revision).toBe(
              head.snapshot.revision
            );
            rollbacks++;
          }
          lost = round % 7 === 2;
          if (lost) {
            await expect(
              data.editContent(plugin, sample.ref, action, head.snapshot.revision)
            ).rejects.toThrow("plugin commit receipt lost");
            await expect(
              data.editContent(plugin, sample.ref, action, head.snapshot.revision)
            ).rejects.toThrow();
          } else await data.editContent(plugin, sample.ref, action, head.snapshot.revision);
          const saved = await port.request<{
              detail: ContentDetailResponse;
              state: ContentStateReadResponse | null;
            }>({ action: "readContent", id: sample.id }),
            base = await normalizeContentStateRead(saved.state, {
              sourceId: "library",
              documentId: sample.documentId,
            });
          if (!base) throw new Error("initial cold write anchor absent");
          if (!sample.states.length) {
            const initial = new Y.Doc({ gc: false });
            try {
              Y.applyUpdate(initial, base64ToBytes(base.state));
              sample.states.push({ hash: base.hash, content: readNodeDocument(initial).content });
            } finally {
              initial.destroy();
            }
          }
          const snapshot = await ContentSaveSnapshot.reconcile(
              saved.detail,
              { database: "fixture.db", generation: "generation", version: 0 },
              base
            ),
            prepared = await snapshot.prepare(),
            doc = new Y.Doc({ gc: false });
          try {
            Y.applyUpdate(doc, base64ToBytes(prepared.documentState.state));
            expect(readDocumentIdentity(doc).documentId).toBe(sample.documentId);
            sample.states.push({
              hash: prepared.documentState.hash,
              content: readNodeDocument(doc).content,
            });
          } finally {
            doc.destroy();
          }
          await port.request({
            action: "pluginWrite",
            token,
            database: "fixture.db",
            pluginId: plugin.pluginId,
            request: {
              method: "content",
              ref: sample.ref,
              ...prepared,
              nodes: prepared.content,
              count: 0,
              expectedGeneration: "generation",
            },
          });
          if (round % 6 === 5 && index === 5) {
            await port.request({ action: "reopen" });
            reopens++;
          }
        }
        if (round % 6 === 4) {
          await port.request({ action: "revokePlugin" });
          await expect(data.readContent(plugin, samples[0]?.ref ?? "", "nodes")).rejects.toThrow(
            "宿主会话已结束"
          );
          data.dispose();
          await host.dispose();
          token = `plugin-renewed-${round}`;
          await port.request({ action: "renewPlugin", token });
          ({ data, host, plugin } = await session());
          renewals++;
        }
      }
      for (const record of records) {
        const path = await port.request<string>({ action: "resolve", reference: record.reference });
        expect(hash(readFileSync(path))).toBe(record.hash);
      }
      const versions = db
          .prepare("SELECT * FROM content_history_versions ORDER BY document_id,sequence")
          .all(),
        byId = new Map(versions.map(row => [String(row.id), row]));
      for (const sample of samples) {
        const nodeIds = (nodes: readonly ContentNode[]): string[] =>
            nodes.flatMap(node =>
              Array.isArray(node.children) ? [String(node.collabId), ...nodeIds(node.children)] : []
            ),
          initialIds = nodeIds(sample.states[0]?.content ?? []).sort();
        expect(initialIds.length).toBeGreaterThan(0);
        for (const state of sample.states)
          expect(nodeIds(state.content).sort()).toEqual(initialIds);
        const expected = new Map(sample.states.map(state => [state.hash, state.content])),
          seenStates = new Set<string>();
        for (const row of versions.filter(v => v.document_id === sample.documentId)) {
          const chain = [],
            seen = new Set();
          let current = row;
          for (;;) {
            expect(seen.has(current.id)).toBe(false);
            seen.add(current.id);
            chain.unshift(current);
            if (current.checkpoint) break;
            const next = byId.get(String(current.previous_id));
            if (!next) throw new Error("historical chain absent");
            current = next;
          }
          const doc = new Y.Doc({ gc: false });
          try {
            for (const part of chain) {
              if (!(part.state instanceof Uint8Array)) throw new Error("history bytes absent");
              Y.applyUpdate(doc, part.state);
            }
            expect(doc.store.pendingStructs || doc.store.pendingDs).toBeFalsy();
            expect([...doc.getMap("node-tree:nodes").keys()].sort()).toEqual(initialIds);
            const digest = hash(Y.encodeStateAsUpdate(doc));
            if (!expected.has(digest))
              throw new Error("archived plugin state was not generated by an accepted write");
            expect(readNodeDocument(doc).content).toEqual(expected.get(digest));
            seenStates.add(digest);
          } finally {
            doc.destroy();
          }
        }
        expect([...seenStates].sort()).toEqual([...expected.keys()].sort());
      }
      expect(
        db.prepare("SELECT count(*) AS count FROM content_document_intents").get()?.count
      ).toBe(0);
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents: samples.length,
        rounds: 24,
        acceptedColdWrites: 144,
        imports,
        writes,
        rollbacks,
        importRollbacks,
        ackLosses,
        renewals,
        reopens,
        historyVersions: versions.length,
        finalStateBytes: db
          .prepare("SELECT length(state) AS bytes FROM content_document_states ORDER BY content_id")
          .all()
          .map(row => Number(row.bytes)),
        resourcesVerified: records.length,
        sourceUnchanged: true,
        productionMobileDataAdapter: true,
        realRustDataWrites: true,
        actualMobileWebViewPending: true,
        nativeAutomaticSyncPending: true,
        samples,
        records,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/mobile-plugin-resources-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      data.dispose();
      await host.dispose();
      await port.close();
      db.close();
      source.close();
      vi.mocked(invoke).mockReset();
    }
  },
  240000
);

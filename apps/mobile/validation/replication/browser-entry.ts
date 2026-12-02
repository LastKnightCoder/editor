import { ReplicaStore } from "@tau/database-replication/store";
import type { CapturedSourceConfiguration } from "@tau/database-replication/captured-source";
import { createMobileCapturePlanner, type ReplicaInvoke } from "../../src/services/replica-capture";
import { createMobileReplicaWorker } from "../../src/services/replica-worker/endpoint";
import { settleLibraryRequests } from "../../src/services/ipc-requests";
import { MobileReplicaHost } from "../../src/services/replica-host";
import { HttpReplicaProvider } from "@tau/database-replication/http-provider";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { Buffer } from "@tau/database-replication/bytes";
import { canonicalJson, type TablePolicy } from "@tau/db-schema/replication";

const assert = (condition: unknown, message: string): void => {
  if (!condition) throw new Error(message);
};
export interface BrowserReplicaFixture {
  configuration: CapturedSourceConfiguration;
  policies: Record<string, TablePolicy>;
  schema: string;
  relayToken: string;
}
export async function runReplicationBrowser(fixture: BrowserReplicaFixture) {
  let closed = false,
    writes = 0,
    faults = 0;
  let injection: "late" | "stale" | "lost" | "crash" | undefined;
  let mobile: Awaited<ReturnType<typeof createMobileReplicaWorker>> | undefined;
  let host: MobileReplicaHost | undefined;
  let readBarrier: { reached(): void; wait: Promise<void> } | undefined;
  let startupBarrier: { reached(): void; wait: Promise<void> } | undefined;
  let receiveFaults = 0,
    crashes = 0,
    notices = 0;
  let heartbeatTicks = 0;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const native = async <T>(input: unknown): Promise<T> => {
    const response = await fetch("/replica-native", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const value = (await response.json()) as { result?: T; error?: string };
    if (!response.ok || value.error)
      throw new Error(value.error ?? `native failure ${response.status}`);
    return value.result as T;
  };
  const scope = { database: "library", configuration: fixture.configuration };
  const transport: ReplicaInvoke = async <T>(
    command: string,
    args: { payload: unknown }
  ): Promise<T> => {
    if (command === "replica_endpoint") {
      const payload = args.payload as { request: { command: string } };
      const fault = payload.request.command === "commit" ? injection : undefined;
      if (fault) injection = undefined;
      if (fault === "late")
        await native({
          action: "business",
          kind: "statement",
          sql: "UPDATE browser_facts SET score=score+1 WHERE id=1",
        });
      if (fault === "stale")
        await native({ action: "unmanaged", sql: "UPDATE replica_state SET actor_id=actor_id" });
      const result = await native<T>({
        action: "endpoint",
        payload,
        crashAfter: fault === "crash",
      });
      if (fault === "lost") throw new Error("native receive acknowledgement lost");
      if (payload.request.command === "query" && readBarrier) {
        const barrier = readBarrier;
        readBarrier = undefined;
        barrier.reached();
        await barrier.wait;
      }
      return result;
    }
    const names: Record<string, string> = {
      replica_capture_observe: "observe",
      replica_capture_snapshot: "snapshot",
      replica_capture_inverse: "inverse",
      replica_capture_tail: "tail",
      replica_capture_commit: "convert",
    };
    const action = names[command];
    if (!action) throw new Error("unexpected mobile capture command");
    const value = args.payload as Record<string, unknown>;
    const result = await native<T>(
      action === "tail"
        ? { action, request: value }
        : action === "snapshot"
          ? { action }
          : { action, ...(action === "observe" ? { scope: value } : value) }
    );
    if (command === "replica_capture_observe" && startupBarrier) {
      const barrier = startupBarrier;
      startupBarrier = undefined;
      barrier.reached();
      await barrier.wait;
    }
    return result;
  };
  const { runtime, planner } = await createMobileCapturePlanner(
    scope,
    { policies: fixture.policies, maxBatches: 5 },
    () => {
      if (closed) throw new Error("browser capture scope closed");
    },
    transport
  );
  const stores: ReplicaStore[] = [],
    syncs: AutomaticReplicaSync[] = [];
  let stale = 0;
  try {
    for (let round = 0; round < 32; round++) {
      await native({
        action: "business",
        kind: "transaction",
        sql: `UPDATE browser_facts SET label='原生正文😀-${round}',score=score+1 WHERE id=1;INSERT INTO browser_facts(label,score,note,bytes,wide)VALUES('新增-${round}',${round},'original',x'00FF01',9007199254740993);INSERT INTO browser_refs(owner)VALUES(last_insert_rowid());INSERT INTO browser_owned(owner,native_note)SELECT owner,'native-owned-${round}' FROM browser_refs WHERE id=last_insert_rowid();`,
      });
      writes++;
      if (round % 8 === 3) {
        await native({ action: "failConversion" });
        try {
          await planner.convert();
          throw new Error("conversion fault was swallowed");
        } catch (error) {
          assert(
            error instanceof Error && error.message.includes("native conversion fault"),
            "wrong failure"
          );
          faults++;
        }
        await native({ action: "resumeConversion" });
      }
      const result = await planner.convert();
      assert(result.status === "committed", "browser native capture did not commit");
      if (result.status === "stale") stale++;
    }
    const snapshotCount = planner.diagnostics.snapshots;
    assert((await planner.convert()).status === "idle", "browser idle queue remained");
    assert(planner.diagnostics.snapshots === snapshotCount, "idle browser read copied database");
    assert(planner.diagnostics.tailBatches > 0, "browser never continued native captured inputs");
    const value = await native<{ image: string }>({ action: "snapshot" });
    const sender = await ReplicaStore.open(
      runtime.open(Buffer.from(value.image, "base64")),
      {
        source: fixture.configuration.sourceId,
        epoch: fixture.configuration.epoch,
        actor: fixture.configuration.actor,
      },
      fixture.policies
    );
    stores.push(sender);
    for (const actor of ["browser-receiver", "browser-full-replay"]) {
      const driver = runtime.open();
      driver.db.exec(fixture.schema);
      stores.push(
        await ReplicaStore.open(
          driver,
          { source: fixture.configuration.sourceId, epoch: fixture.configuration.epoch, actor },
          fixture.policies,
          sender.checkpoint(),
          undefined,
          undefined,
          { eventWindow: actor === "browser-full-replay" ? false : undefined }
        )
      );
    }
    const receiver = stores[1],
      oracle = stores[2];
    if (!receiver || !oracle) throw new Error("browser receivers absent");
    receiver.write(db =>
      db
        .prepare("UPDATE browser_facts SET note='browser concurrent input' WHERE label='initial'")
        .run()
    );
    // 基线中的原对象已被来源改名，按本机映射中的共同版本寻找，不能假设接收地址是1。
    assert(receiver.frames().length === 1, "browser concurrent baseline row was not found");
    const provider = new HttpReplicaProvider(location.origin, fixture.relayToken);
    for (const store of [sender, receiver]) {
      const sync = new AutomaticReplicaSync(store, provider, 1, 60000);
      syncs.push(sync);
      await sync.start();
    }
    for (let pass = 0; pass < 3; pass++) for (const sync of syncs) await sync.flush();
    for (const frame of [...sender.frames()].reverse()) {
      await oracle.receive(frame);
      await oracle.receive(frame);
    }
    oracle.reconcile();
    const expected = canonicalJson(sender.logicalRows());
    assert(
      canonicalJson(receiver.logicalRows()) === expected &&
        canonicalJson(oracle.logicalRows()) === expected,
      "WASM HTTP peers diverged"
    );
    assert(
      receiver.driver.db
        .prepare("SELECT count(*) FROM browser_facts WHERE note='browser concurrent input'")
        .pluck()
        .get() === 1n,
      "browser concurrent field disappeared"
    );
    assert(
      receiver.driver.db
        .prepare("SELECT wide FROM browser_facts WHERE bytes IS NOT NULL LIMIT 1")
        .pluck()
        .get() === 9007199254740993n,
      "browser rounded wide integer"
    );
    const image = receiver.driver.db.serialize();
    const reopened = await ReplicaStore.open(
      runtime.open(image),
      receiver.configuration,
      fixture.policies
    );
    try {
      assert(canonicalJson(reopened.logicalRows()) === expected, "WASM image reopen lost versions");
    } finally {
      reopened.close();
    }
    for (const store of stores) {
      assert(
        store.driver.db.pragma("integrity_check", { simple: true }) === "ok",
        "WASM integrity failed"
      );
      assert(
        (store.driver.db.pragma("foreign_key_check") as unknown[]).length === 0,
        "WASM foreign keys failed"
      );
    }
    for (const sync of syncs.splice(0).reverse()) await sync.stop();
    await planner.close();
    const openMobile = async () => {
      const value = await createMobileReplicaWorker(
        scope,
        { policies: fixture.policies, maxBatches: 5 },
        () => {
          if (closed) throw new Error("browser capture scope closed");
        },
        transport
      );
      value.endpoint.onCommitted(() => {
        notices++;
      });
      return value;
    };
    mobile = await openMobile();
    heartbeat = setInterval(() => {
      heartbeatTicks++;
    }, 5);
    const source = await mobile.endpoint.checkpointSource();
    let checkpointPages = 0,
      checkpointRows = 0;
    for await (const page of source.pages) {
      checkpointPages++;
      checkpointRows += page.length;
    }
    assert(
      checkpointRows === source.rowCount && checkpointPages > 1,
      "worker checkpoint did not stream the complete baseline"
    );
    let staleCommits = 0;
    const receiveRoundStart = performance.now();
    for (let round = 0; round < 32; round++) {
      await native({
        action: "business",
        kind: "transaction",
        sql: `UPDATE browser_facts SET label='native-live-${round}',score=score+1 WHERE id=1;UPDATE browser_owned SET native_note='native-live-${round}' WHERE owner IN(SELECT id FROM browser_facts WHERE bytes IS NULL);`,
      });
      const known = new Set(receiver.frames().map(frame => Buffer.from(frame).toString("base64")));
      receiver.write(db => {
        db.prepare("UPDATE browser_facts SET note=? WHERE bytes IS NULL").run(
          `remote-live-${round}`
        );
        const updated = db
          .prepare(
            "UPDATE browser_owned SET remote_note=? WHERE owner IN(SELECT id FROM browser_facts WHERE bytes IS NULL)"
          )
          .run(`remote-live-${round}`);
        assert(
          Number(updated.changes) === 1,
          "remote workload did not update exactly its own parent metadata"
        );
        const inserted = db
          .prepare(
            "INSERT INTO browser_facts(label,score,note,bytes,wide)VALUES(?,?,'remote',x'AB00CD',9007199254740993)"
          )
          .run(`remote-created-${round}`, round);
        db.prepare("INSERT INTO browser_refs(owner)VALUES(?)").run(inserted.lastInsertRowid);
        db.prepare("INSERT INTO browser_owned(owner,remote_note)VALUES(?,?)").run(
          inserted.lastInsertRowid,
          `remote-owned-${round}`
        );
        if (round % 4 === 3) {
          db.prepare(
            "DELETE FROM browser_refs WHERE owner IN(SELECT id FROM browser_facts WHERE label=?)"
          ).run(`remote-created-${round - 1}`);
          db.prepare("DELETE FROM browser_facts WHERE label=?").run(`remote-created-${round - 1}`);
        }
        if (round === 31) {
          const insert = db.prepare(
            "INSERT INTO browser_facts(label,score,note,bytes,wide)VALUES(?,?,'worker bulk input',x'AB00CD',9007199254740993)"
          );
          for (let index = 0; index < 1024; index++) insert.run(`worker-bulk-${index}`, index);
        }
      });
      const fresh = receiver
        .frames()
        .filter(frame => !known.has(Buffer.from(frame).toString("base64")));
      assert(fresh.length === 1, "remote transaction did not produce one event");
      const frame = fresh[0];
      if (!frame) throw new Error("remote event absent");
      const fault = round % 8;
      if (fault === 3)
        await native({
          action: "unmanaged",
          sql: "CREATE TEMP TRIGGER fail_receive BEFORE INSERT ON main.replica_inbox BEGIN SELECT RAISE(ABORT,'native receive fault');END",
        });
      if (fault === 4) injection = "late";
      if (fault === 5) injection = "stale";
      if (fault === 6) injection = "lost";
      if (round === 7 || round === 23) injection = "crash";
      const shouldFail = fault === 3 || fault === 4 || fault === 6 || injection === "crash";
      const before = notices;
      let failed = false;
      try {
        await mobile.endpoint.receive(frame);
      } catch (error) {
        failed = true;
        const message = error instanceof Error ? error.message : String(error);
        assert(
          /Native apply refused|CAPTURE_PENDING|acknowledgement lost|exited 95/.test(message),
          `unexpected receive failure: ${message}`
        );
        assert(notices === before, "failed receive published a speculative notice");
        receiveFaults++;
      }
      assert(failed === shouldFail, "receive fault did not reach native installation");
      if (fault === 3) await native({ action: "unmanaged", sql: "DROP TRIGGER fail_receive" });
      if (round === 7 || round === 23) {
        staleCommits += (await mobile.diagnostics()).receive.staleCommits;
        await mobile.close();
        await native({ action: "reopen" });
        crashes++;
        mobile = await openMobile();
      }
      await mobile.endpoint.receive(frame);
      await mobile.endpoint.receive(frame);
      await mobile.endpoint.reconcile();
    }
    staleCommits += (await mobile.diagnostics()).receive.staleCommits;
    assert(staleCommits >= 4, "native CAS races never rejected stale candidates");
    const liveSync = new AutomaticReplicaSync(mobile.endpoint, provider, 1, 60000);
    const peerSync = new AutomaticReplicaSync(receiver, provider, 1, 60000);
    syncs.push(liveSync, peerSync);
    await liveSync.start();
    await peerSync.start();
    for (let pass = 0; pass < 3; pass++) for (const sync of syncs) await sync.flush();
    for (const frame of [...(await mobile.endpoint.frames())].reverse()) {
      await oracle.receive(frame);
      await oracle.receive(frame);
    }
    oracle.reconcile();
    const finalSnapshot = await native<{ image: string }>({ action: "snapshot" });
    const durable = await ReplicaStore.open(
      runtime.open(Buffer.from(finalSnapshot.image, "base64")),
      {
        source: fixture.configuration.sourceId,
        epoch: fixture.configuration.epoch,
        actor: fixture.configuration.actor,
      },
      fixture.policies
    );
    stores.push(durable);
    const finalExpected = canonicalJson(durable.logicalRows());
    assert(
      canonicalJson(receiver.logicalRows()) === finalExpected &&
        canonicalJson(oracle.logicalRows()) === finalExpected,
      "native receive, HTTP peer and full replay diverged"
    );
    assert(
      (await mobile.endpoint.rows("SELECT count(*) AS total FROM replica_capture_batches"))[0]
        ?.total === 0n,
      "remote installation echoed a captured source transaction"
    );
    assert(
      (await mobile.endpoint.rows("SELECT score,note FROM browser_facts WHERE id=1"))[0]?.score ===
        68n,
      "late local write was overwritten or duplicated"
    );
    assert(
      (await mobile.endpoint.rows("SELECT score,note FROM browser_facts WHERE id=1"))[0]?.note ===
        "remote-live-31",
      "remote concurrent field was not installed in the native connection"
    );
    assert(
      (
        await mobile.endpoint.rows(
          "SELECT count(*) AS total FROM browser_facts WHERE label LIKE 'remote-created-%'"
        )
      )[0]?.total === 24n,
      "remote create/delete transactions lost their lifecycle"
    );
    const ownedCommon = await mobile.endpoint.rows(
      "SELECT d.native_note,d.remote_note FROM browser_owned d JOIN browser_facts f ON f.id=d.owner WHERE f.bytes IS NULL"
    );
    assert(
      ownedCommon.length === 1 &&
        ownedCommon[0]?.native_note === "native-live-31" &&
        ownedCommon[0]?.remote_note === "remote-live-31",
      "inferred primary-key owner lost independent concurrent fields"
    );
    const nativeOwned = await mobile.endpoint.rows(
      "SELECT f.label,d.native_note FROM browser_facts f JOIN browser_owned d ON d.owner=f.id WHERE f.label LIKE '新增-%'"
    );
    assert(
      nativeOwned.length === 32 &&
        nativeOwned.every(
          row =>
            typeof row.label === "string" &&
            row.native_note === `native-owned-${row.label.slice(3)}`
        ),
      "native captured owned keys lost their original parents"
    );
    const remoteOwned = await mobile.endpoint.rows(
      "SELECT f.label,d.remote_note FROM browser_facts f JOIN browser_owned d ON d.owner=f.id WHERE f.label LIKE 'remote-created-%'"
    );
    assert(
      remoteOwned.length === 24 &&
        remoteOwned.every(
          row =>
            typeof row.label === "string" &&
            row.remote_note === `remote-owned-${row.label.slice("remote-created-".length)}`
        ),
      "remote owned keys or cascading deletions diverged"
    );
    const receive = {
      rounds: 32,
      faults: receiveFaults,
      crashes,
      staleCommits,
      notices,
      elapsedMs: performance.now() - receiveRoundStart,
      diagnostics: await mobile.diagnostics(),
      nativeHttpAndFullReplayEqual: true,
      inferredOwnedKeys: {
        common: ownedCommon[0],
        nativeRows: nativeOwned.length,
        remoteRows: remoteOwned.length,
      },
    };
    for (const sync of syncs.splice(0).reverse()) await sync.stop();
    let releaseRead: (() => void) | undefined, reachedRead: (() => void) | undefined;
    const reached = new Promise<void>(resolve => {
      reachedRead = resolve;
    });
    const wait = new Promise<void>(resolve => {
      releaseRead = resolve;
    });
    if (!reachedRead || !releaseRead) throw new Error("native read barrier absent");
    readBarrier = { reached: reachedRead, wait };
    const delayedRead = mobile.endpoint.rows("SELECT count(*) AS total FROM replica_events");
    const suppressed = delayedRead.then(
      () => {
        throw new Error("closed endpoint delivered a late native reply");
      },
      error => {
        assert(
          error instanceof Error && error.message.includes("REPLICA_CLOSED"),
          "unexpected closed endpoint failure"
        );
      }
    );
    await reached;
    let drained = false;
    const drain = settleLibraryRequests().then(() => {
      drained = true;
    });
    await Promise.resolve();
    assert(!drained, "library replacement ignored an active native receive request");
    const stopping = mobile.close();
    releaseRead();
    await Promise.all([suppressed, stopping, drain]);
    assert(drained, "closed endpoint leaked a tracked native request");
    let releaseStartup: (() => void) | undefined, reachedStartup: (() => void) | undefined;
    const startupReached = new Promise<void>(resolve => {
      reachedStartup = resolve;
    });
    const startupWait = new Promise<void>(resolve => {
      releaseStartup = resolve;
    });
    if (!releaseStartup || !reachedStartup) throw new Error("startup barrier absent");
    startupBarrier = { reached: reachedStartup, wait: startupWait };
    const startupController = new AbortController();
    const opening = createMobileReplicaWorker(
      scope,
      { policies: fixture.policies },
      () => undefined,
      transport,
      startupController.signal
    );
    const canceledOpening = opening.then(
      async value => {
        await value.close();
        throw new Error("canceled worker startup succeeded");
      },
      error => {
        assert(
          error instanceof Error && error.message.includes("REPLICA_CLOSED"),
          "worker startup returned unexpected cancellation"
        );
      }
    );
    await startupReached;
    startupController.abort();
    let startupDrained = false;
    const startupDrain = settleLibraryRequests().then(() => {
      startupDrained = true;
    });
    await Promise.resolve();
    assert(!startupDrained, "canceled startup ignored an active native request");
    releaseStartup();
    await Promise.all([canceledOpening, startupDrain]);
    let providerOpens = 0,
      providerCloses = 0,
      networkFailures = 0;
    let offline = false;
    let releaseProvider: (() => void) | undefined, reachedProvider: (() => void) | undefined;
    const providerReached = new Promise<void>(resolve => {
      reachedProvider = resolve;
    });
    const providerWait = new Promise<void>(resolve => {
      releaseProvider = resolve;
    });
    host = new MobileReplicaHost(
      {
        scope,
        options: { policies: fixture.policies, maxBatches: 5 },
        schemaRevision: 1,
        pollMilliseconds: 100,
        provider: async signal => {
          providerOpens++;
          if (providerOpens === 1) {
            reachedProvider?.();
            await providerWait;
          }
          const actual = new HttpReplicaProvider(location.origin, fixture.relayToken);
          const check = () => {
            if (signal.aborted) throw new Error("host provider closed");
            if (offline) {
              networkFailures++;
              throw new Error("host provider offline");
            }
          };
          return {
            get: async name => {
              check();
              const value = await actual.get(name);
              check();
              return value;
            },
            putImmutable: async (name, bytes) => {
              check();
              await actual.putImmutable(name, bytes);
              check();
            },
            list: async (prefix, after) => {
              check();
              const value = await actual.list(prefix, after);
              check();
              return value;
            },
            changes: async (prefix, cursor) => {
              check();
              const value = await actual.changes(prefix, cursor);
              check();
              return value;
            },
            close: async () => {
              providerCloses++;
            },
          };
        },
      },
      () => {
        if (closed) throw new Error("browser host scope closed");
      },
      transport
    );
    const automaticPeer = new AutomaticReplicaSync(receiver, provider, 1, 60000);
    syncs.push(automaticPeer);
    await automaticPeer.start();
    const startingHost = host.resume();
    await providerReached;
    const stoppingHost = host.pause();
    if (!releaseProvider) throw new Error("provider startup barrier absent");
    releaseProvider();
    await Promise.all([startingHost, stoppingHost]);
    assert(
      host.status.phase === "stopped" && providerOpens === 1 && providerCloses === 1,
      "pause during startup retained an obsolete provider or worker"
    );
    const waitForHost = () =>
      new Promise<void>((resolve, reject) => {
        if (host?.status.phase === "idle") {
          resolve();
          return;
        }
        const timer = setTimeout(() => {
          unsubscribe?.();
          reject(new Error("automatic mobile host did not recover"));
        }, 15000);
        const unsubscribe = host?.onStatus(status => {
          if (status.phase === "idle") {
            clearTimeout(timer);
            unsubscribe?.();
            resolve();
          }
        });
      });
    for (let round = 0; round < 6; round++) {
      await host.pause();
      assert(host.status.phase === "stopped", "paused host remained active");
      await native({
        action: "business",
        kind: "statement",
        sql: "UPDATE browser_facts SET score=score+1 WHERE id=1",
      });
      receiver.write(db =>
        db.prepare("UPDATE browser_facts SET note=? WHERE bytes IS NULL").run(`host-live-${round}`)
      );
      await automaticPeer.flush();
      offline = round % 2 === 1;
      if (offline) {
        let failed = false;
        try {
          await host.resume();
        } catch (error) {
          failed = error instanceof Error && error.message.includes("host provider offline");
        }
        assert(
          failed && host.status.phase === "error",
          "network outage was reported as synchronized"
        );
        offline = false;
        await waitForHost();
      } else await Promise.all([host.resume(), host.resume()]);
      await automaticPeer.flush();
    }
    await host.pause();
    assert(
      providerOpens === 7 && providerCloses === 7,
      "pause or repeated resume leaked a provider session"
    );
    const finalNative = await native<{ image: string }>({ action: "snapshot" });
    const finalDurable = await ReplicaStore.open(
      runtime.open(Buffer.from(finalNative.image, "base64")),
      {
        source: fixture.configuration.sourceId,
        epoch: fixture.configuration.epoch,
        actor: fixture.configuration.actor,
      },
      fixture.policies
    );
    stores.push(finalDurable);
    for (const frame of [...finalDurable.frames()].reverse()) {
      await oracle.receive(frame);
      await oracle.receive(frame);
    }
    oracle.reconcile();
    assert(
      canonicalJson(finalDurable.logicalRows()) === canonicalJson(receiver.logicalRows()) &&
        canonicalJson(finalDurable.logicalRows()) === canonicalJson(oracle.logicalRows()),
      "automatic host resume did not converge with HTTP and full replay"
    );
    assert(
      finalDurable.driver.db.prepare("SELECT score FROM browser_facts WHERE id=1").pluck().get() ===
        74n,
      "paused source writes were lost or duplicated"
    );
    assert(
      finalDurable.driver.db.prepare("SELECT note FROM browser_facts WHERE id=1").pluck().get() ===
        "host-live-5",
      "paused remote input did not arrive"
    );
    await host.close();
    clearInterval(heartbeat);
    heartbeat = undefined;
    assert(heartbeatTicks > 0, "main thread did not continue while worker planned");
    return {
      peerImages: [finalDurable, receiver, oracle].map(store => ({
        actor: store.configuration.actor,
        image: Buffer.from(store.driver.db.serialize()).toString("base64"),
      })),
      writes,
      faults,
      stale,
      planner: planner.diagnostics,
      nativeEvents: String(
        sender.driver.db
          .prepare("SELECT count(*) FROM replica_events WHERE actor=?")
          .pluck()
          .get(fixture.configuration.actor)
      ),
      peerEvents: sender.frames().length,
      browserSqlite: runtime.sqlite.version.libVersion,
      wasmNativeCaptureConfirmed: true,
      httpAndFullReplayEqual: true,
      reopenAndTypesPreserved: true,
      receive,
      closedReplySuppressed: true,
      replacementWaitsForNativeRequests: true,
      worker: {
        runtime: "dedicated-worker",
        heartbeatTicks,
        checkpointPages,
        checkpointRows,
        bulkRows: 1024,
        canceledStartupDrained: true,
      },
      lifecycle: {
        cycles: 6,
        providerOpens,
        providerCloses,
        networkFailures,
        automaticRetry: true,
        pauseResumeAndFullReplayEqual: true,
        pausedStartupClosed: true,
      },
      fullObjectiveComplete: false,
    };
  } finally {
    clearInterval(heartbeat);
    for (const sync of syncs.reverse()) await sync.stop();
    await mobile?.close();
    await host?.close();
    await planner.close();
    closed = true;
    for (const store of stores.reverse()) if (store.driver.db.open) store.close();
  }
}

declare global {
  interface Window {
    runReplicationBrowser: typeof runReplicationBrowser;
  }
}
window.runReplicationBrowser = runReplicationBrowser;

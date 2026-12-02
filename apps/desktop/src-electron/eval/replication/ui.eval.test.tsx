import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery, notifyManager } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { createEditor, Node as SlateNode, Transforms } from "slate";
import { Editable, Slate, withReact } from "slate-react";
import { NodeTree } from "@tau/collaboration";
import { withNodeTree } from "@tau/editor-collab";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import {
  startLocalReplicaRelay,
  LoopbackReplicaProvider,
} from "../../main/modules/database-replication/local-relay";
import {
  connectReplicaDocument,
  connectReplicaQueries,
} from "../../main/modules/database-replication/live";
import { binding, namespace, peer } from "./fixture";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
notifyManager.setScheduler(queueMicrotask);

async function network(left: ReplicaStore, right: ReplicaStore) {
  const relay = await startLocalReplicaRelay({
    database: join(mkdtempSync(join(tmpdir(), "tau-ui-sync-")), "relay.db"),
  });
  const a = new AutomaticReplicaSync(
      left,
      new LoopbackReplicaProvider(relay.url, relay.token),
      1,
      100
    ),
    b = new AutomaticReplicaSync(
      right,
      new LoopbackReplicaProvider(relay.url, relay.token),
      1,
      100
    );
  try {
    await a.start();
    await b.start();
  } catch (error) {
    await a.stop();
    await b.stop();
    await relay.close();
    throw error;
  }
  return {
    a,
    b,
    async close() {
      await a.stop();
      await b.stop();
      await relay.close();
    },
  };
}

it("真实接收在后台查询期间保留旧列表、输入、选区和页面实例", async () => {
  const left = await peer(),
    right = await peer(left.checkpoint());
  left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('已有待办','')").run());
  const net = await network(left, right);
  await net.b.flush();
  const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
    }),
    key = ["live-notes"],
    stop = connectReplicaQueries(right, client, key, ["notes"]);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let mounts = 0,
    unmounts = 0,
    loading = 0;
  let hold: ReturnType<typeof Promise.withResolvers<void>> | undefined,
    started: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  function Screen() {
    useEffect(() => {
      mounts++;
      return () => {
        unmounts++;
      };
    }, []);
    const query = useQuery({
      queryKey: key,
      queryFn: async () => {
        if (hold) {
          const blocked = hold;
          hold = undefined;
          started?.resolve();
          await blocked.promise;
        }
        return right.driver.db.prepare("SELECT title FROM notes ORDER BY title").all() as {
          title: string;
        }[];
      },
    });
    if (query.isPending) {
      loading++;
      return <output role="status" />;
    }
    if (!query.data) return <output role="alert" />;
    return (
      <section>
        <input aria-label="draft" defaultValue="" />
        <div data-scroll>
          {query.data.map(row => (
            <p key={row.title}>{row.title}</p>
          ))}
        </div>
      </section>
    );
  }
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <Screen />
        </QueryClientProvider>
      );
    });
    await vi.waitFor(() => expect(host.textContent).toContain("已有待办"));
    const input = host.querySelector("input"),
      scroll = host.querySelector("[data-scroll]");
    if (!input || !(scroll instanceof HTMLElement)) throw new Error("界面未就绪");
    input.value = "未保存草稿";
    input.focus();
    input.setSelectionRange(1, 3);
    scroll.scrollTop = 81;
    const previousLoading = loading,
      connection = right.driver.db;
    hold = Promise.withResolvers<void>();
    const blocked = hold;
    started = Promise.withResolvers<void>();
    await act(async () => {
      left.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('新增待办','')").run());
      await net.a.flush();
      await net.b.flush();
    });
    await started.promise;
    expect(host.querySelector("input")).toBe(input);
    expect(host.textContent).toContain("已有待办");
    expect(host.querySelector("[role=status]")).toBeNull();
    expect(loading).toBe(previousLoading);
    await act(async () => {
      blocked.resolve();
    });
    await vi.waitFor(() => expect(host.textContent).toContain("新增待办"));
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
    expect(right.driver.db).toBe(connection);
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("未保存草稿");
    expect(input.selectionStart).toBe(1);
    expect(input.selectionEnd).toBe(3);
    expect(scroll.scrollTop).toBe(81);
  } finally {
    stop();
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    await net.close();
    left.close();
    right.close();
  }
});

it("NodeTree 与 Slate 在尾段重算接收更新时合入本机未保存输入并调整选区", async () => {
  const policies = { documents: { codecs: { body: "yjs-update@2" } } };
  const make = () => {
    const driver = new ReplicaDriver({ nativeBinding: binding });
    driver.db.exec(
      "CREATE TABLE documents(id TEXT PRIMARY KEY NOT NULL,body BLOB NOT NULL,label TEXT NOT NULL DEFAULT '')"
    );
    return driver;
  };
  const left = await ReplicaStore.open(
      make(),
      { ...namespace, actor: randomUUID() },
      policies,
      undefined,
      undefined,
      standardReplicaCodecs
    ),
    right = await ReplicaStore.open(
      make(),
      { ...namespace, actor: randomUUID() },
      policies,
      left.checkpoint(),
      undefined,
      standardReplicaCodecs
    );
  const source = new NodeTree(new Y.Doc({ gc: false }));
  source.insertNode(
    { type: "paragraph", collabId: "body", children: [{ type: "formatted", text: "底稿" }] },
    null,
    0,
    null,
    true
  );
  left.write(db =>
    db
      .prepare("INSERT INTO documents(id,body) VALUES('doc',?)")
      .run(Buffer.from(Y.encodeStateAsUpdate(source.doc)))
  );
  const net = await network(left, right);
  await net.b.flush();
  const bytes = () => {
    const bytes = right.driver.db
      .prepare("SELECT body FROM documents WHERE id='doc'")
      .pluck()
      .get();
    if (!ArrayBuffer.isView(bytes)) throw new Error("正文状态缺失");
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  };
  const local = new NodeTree(new Y.Doc({ gc: false }));
  Y.applyUpdate(local.doc, bytes());
  const editor = withNodeTree(withReact(createEditor()), local, {});
  editor.connectNodeTree();
  const stop = connectReplicaDocument(right, local.doc, "documents", bytes),
    host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let mounts = 0,
    unmounts = 0;
  function Screen() {
    useEffect(() => {
      mounts++;
      return () => {
        unmounts++;
      };
    }, []);
    return (
      <Slate editor={editor} initialValue={editor.children}>
        <Editable renderElement={props => <p {...props.attributes}>{props.children}</p>} />
      </Slate>
    );
  }
  try {
    await act(async () => {
      root.render(<Screen />);
    });
    const editable = host.querySelector("[data-slate-editor]");
    await act(async () => {
      Transforms.select(editor, { path: [0, 0], offset: 1 });
      Transforms.insertText(editor, "本地");
      editor.flushNodeTreeInputs();
    });
    expect(SlateNode.string(editor)).toBe("底本地稿");
    await net.b.stop();
    right.write(db => db.prepare("UPDATE documents SET label='本机元数据' WHERE id='doc'").run());
    source.insertText("body", 0, "远端", "remote");
    await act(async () => {
      left.write(db =>
        db
          .prepare("UPDATE documents SET body=? WHERE id='doc'")
          .run(Buffer.from(Y.encodeStateAsUpdate(source.doc)))
      );
      await net.a.flush();
      await net.b.start();
    });
    await vi.waitFor(async () => {
      await act(() => Promise.resolve());
      expect(SlateNode.string(editor)).toBe("远端底本地稿");
    });
    expect(host.querySelector("[data-slate-editor]")).toBe(editable);
    expect(editor.selection?.anchor.offset).toBe(5);
    expect(right.replayDiagnostics.windowCommits).toBeGreaterThan(0);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
    right.write(db =>
      db
        .prepare("UPDATE documents SET body=? WHERE id='doc'")
        .run(Buffer.from(Y.encodeStateAsUpdate(local.doc)))
    );
    await net.b.flush();
    await net.a.flush();
    const raw = left.driver.db.prepare("SELECT body FROM documents WHERE id='doc'").pluck().get();
    if (!ArrayBuffer.isView(raw)) throw new Error("回传状态缺失");
    const final = new NodeTree(new Y.Doc({ gc: false }));
    try {
      Y.applyUpdate(final.doc, new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
      expect(final.read()).toEqual(local.read());
    } finally {
      final.dispose();
      final.doc.destroy();
    }
  } finally {
    stop();
    await act(async () => root.unmount());
    host.remove();
    editor.disconnectNodeTree();
    editor.undoManager.destroy();
    local.dispose();
    local.doc.destroy();
    source.dispose();
    source.doc.destroy();
    await net.close();
    left.close();
    right.close();
  }
});

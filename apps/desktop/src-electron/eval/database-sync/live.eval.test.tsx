import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { afterAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createEditor, Node as SlateNode, Transforms } from "slate";
import { Editable, Slate, withReact } from "slate-react";
import { NodeTree } from "@tau/collaboration";
import { withNodeTree } from "@tau/editor-collab";
import { AutomaticSync, ByteTransport, relay } from "./transport";
import { createFixture, Evidence, forward, migration, required } from "./fixtures";
import { connectLiveQueries, connectYjsCell, replicaQueryKey } from "./live";
import type { Replica, Row } from "./replica";

const evidence = new Evidence("live-results.json");
afterAll(() => evidence.save());
function items(rows: Row[]) {
  return rows.map(row => {
    if (typeof row.id !== "string" || typeof row.title !== "string" || typeof row.done !== "number")
      throw new Error("INVALID_QUERY_RESULT");
    return { id: row.id, title: row.title, done: row.done };
  });
}
async function network(a: Replica, b: Replica) {
  const server = await relay();
  const left = new ByteTransport(server.url, bytes => a.receiveBytes(bytes));
  const right = new ByteTransport(server.url, bytes => b.receiveBytes(bytes));
  await Promise.all([left.ready, right.ready]);
  const sync = new AutomaticSync(a, left);
  return {
    sync,
    left,
    right,
    close: async () => {
      await sync.close();
      left.close();
      right.close();
      await server.close();
    },
  };
}

it("远端提交经 WebSocket 自动到达，后台查询期间保留页面、条目、输入、焦点与滚动", async () => {
  const f = createFixture(),
    connection = f.b.db,
    connectionId = f.b.connectionId;
  const net = await network(f.a, f.b);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } },
  });
  const stop = connectLiveQueries(f.b, client);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let mounts = 0,
    unmounts = 0;
  const renders: { pending: boolean; ids: string[] }[] = [];
  let held:
    | {
        started: ReturnType<typeof Promise.withResolvers<void>>;
        release: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  const sql = "SELECT id,title,done FROM records ORDER BY id";
  const key = [...replicaQueryKey(f.b), sql];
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
        if (held) {
          const current = held;
          held = undefined;
          current.started.resolve();
          await current.release.promise;
        }
        return items(f.b.query(sql));
      },
    });
    renders.push({ pending: query.isPending, ids: query.data?.map(item => item.id) ?? [] });
    if (query.isPending) return <output role="status" />;
    return (
      <section>
        <input aria-label="local draft" defaultValue="" />
        <div data-scroll>
          <ul>
            {query.data?.map(item => (
              <li key={item.id} data-id={item.id}>
                <span>{item.title}</span>
                <input type="checkbox" checked={Boolean(item.done)} readOnly />
              </li>
            ))}
          </ul>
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
    await vi.waitFor(async () => {
      await act(() => Promise.resolve());
      expect(host.querySelector("[data-id='base']")).not.toBeNull();
    });
    const initial = renders.length,
      draft = required(host.querySelector<HTMLInputElement>("input[aria-label='local draft']")),
      oldRow = required(host.querySelector("[data-id='base']")),
      scroll = required(host.querySelector<HTMLElement>("[data-scroll]"));
    draft.value = "尚未保存的本地输入";
    draft.focus();
    draft.setSelectionRange(2, 6);
    scroll.scrollTop = 137;
    const started = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    held = { started, release };
    await act(async () => {
      f.a.write(db => {
        db.exec(
          "INSERT INTO records(id,title) VALUES('remote','远端新条目'); UPDATE records SET done=1 WHERE id='base';"
        );
      });
      await net.sync.idle();
      await started.promise;
    });
    expect(net.sync.error).toBeUndefined();
    expect(client.getQueryState(key)?.fetchStatus).toBe("fetching");
    expect(host.querySelector("[role='status']")).toBeNull();
    expect(host.querySelector("[data-id='base']")).toBe(oldRow);
    expect(draft.value).toBe("尚未保存的本地输入");
    expect(document.activeElement).toBe(draft);
    await act(async () => {
      release.resolve();
      await client.refetchQueries({ queryKey: replicaQueryKey(f.b) });
    });
    await vi.waitFor(async () => {
      await act(() => Promise.resolve());
      expect(host.querySelector("[data-id='remote']")?.textContent).toContain("远端新条目");
    });
    expect(host.querySelector("[data-id='base']")).toBe(oldRow);
    expect(host.querySelector("input[aria-label='local draft']")).toBe(draft);
    expect(draft.selectionStart).toBe(2);
    expect(draft.selectionEnd).toBe(6);
    expect(scroll.scrollTop).toBe(137);
    expect(document.activeElement).toBe(draft);
    expect((oldRow.querySelector("input") as HTMLInputElement).checked).toBe(true);
    expect(
      renders.slice(initial).every(value => !value.pending && value.ids.includes("base"))
    ).toBe(true);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
    expect(f.b.db).toBe(connection);
    expect(f.b.connectionId).toBe(connectionId);
    f.a.migrate(migration, 2);
    f.b.migrate(migration, 2);
    await act(async () => {
      f.a.write(db => {
        db.exec(
          "INSERT INTO additions VALUES('new','自动纳入'); UPDATE records SET priority='high' WHERE id='base';"
        );
      });
      await net.sync.idle();
    });
    expect(f.b.query("SELECT value FROM additions")).toEqual([{ value: "自动纳入" }]);
    expect(net.sync.error).toBeUndefined();
    expect(host.querySelector("input[aria-label='local draft']")).toBe(draft);
    expect(mounts).toBe(1);
    evidence.record("continuous-list-no-loading", "verified", {
      realWebSocket: true,
      backgroundReadHeld: true,
      pageMounts: mounts,
      pageUnmountsBeforeDisposal: unmounts,
      rowAndDraftNodesRetained: true,
      focusSelectionScrollRetained: true,
      sameTransportAcrossSchemaUpgrade: true,
      productionPagesMigrated: false,
    });
  } finally {
    stop();
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    await net.close();
    f.cleanup();
  }
}, 20000);

function documentBytes(replica: Replica) {
  const raw = replica.query("SELECT body FROM documents WHERE id='doc'")[0]?.body;
  if (!ArrayBuffer.isView(raw)) throw new Error("MISSING_DOCUMENT_BYTES");
  return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
}
it("真实正文绑定接收已提交 BLOB 后原位更新，保留本机尚未落库文字和选区", async () => {
  const f = createFixture();
  f.a.migrate("CREATE TABLE documents(id TEXT PRIMARY KEY NOT NULL,body BLOB NOT NULL)", 2);
  f.b.migrate("CREATE TABLE documents(id TEXT PRIMARY KEY NOT NULL,body BLOB NOT NULL)", 2);
  const source = new NodeTree(new Y.Doc({ gc: false }));
  source.insertNode(
    { type: "paragraph", collabId: "body", children: [{ type: "formatted", text: "底稿" }] },
    null,
    0,
    null,
    true
  );
  forward(
    f.a,
    f.b,
    required(
      f.a.write(db => {
        db.prepare("INSERT INTO documents VALUES('doc',?)").run(Y.encodeStateAsUpdate(source.doc));
      })
    )
  );
  const peer = new NodeTree(new Y.Doc({ gc: false }));
  Y.applyUpdate(peer.doc, documentBytes(f.b));
  const editor = withNodeTree(withReact(createEditor()), peer, {});
  editor.connectNodeTree();
  const stop = connectYjsCell(f.b, peer.doc, () => documentBytes(f.b));
  const net = await network(f.a, f.b);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let mounts = 0,
    unmounts = 0;
  function EditorView() {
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
      root.render(<EditorView />);
    });
    const editable = required(host.querySelector("[data-slate-editor]"));
    await act(async () => {
      Transforms.select(editor, { path: [0, 0], offset: 1 });
      Transforms.insertText(editor, "本地");
      editor.flushNodeTreeInputs();
    });
    expect(SlateNode.string(editor)).toBe("底本地稿");
    expect(editor.selection?.anchor.offset).toBe(3);
    source.insertText("body", 0, "远端", "spike");
    await act(async () => {
      f.a.write(db => {
        db.prepare("UPDATE documents SET body=? WHERE id='doc'").run(
          Y.encodeStateAsUpdate(source.doc)
        );
      });
      await net.sync.idle();
    });
    expect(net.sync.error).toBeUndefined();
    await vi.waitFor(async () => {
      await act(() => Promise.resolve());
      expect(host.textContent).toContain("远端底本地稿");
    });
    expect(host.querySelector("[data-slate-editor]")).toBe(editable);
    expect(SlateNode.string(editor)).toBe("远端底本地稿");
    expect(editor.selection?.anchor.offset).toBe(5);
    expect(mounts).toBe(1);
    expect(unmounts).toBe(0);
    const outgoing = required(
      f.b.write(db => {
        db.prepare("UPDATE documents SET body=? WHERE id='doc'").run(
          Y.encodeStateAsUpdate(peer.doc)
        );
      })
    );
    forward(f.b, f.a, outgoing);
    const final = new NodeTree(new Y.Doc({ gc: false }));
    Y.applyUpdate(final.doc, documentBytes(f.a));
    try {
      expect(final.read()).toEqual(peer.read());
    } finally {
      final.dispose();
      final.doc.destroy();
    }
    evidence.record("continuous-editor-selection", "verified", {
      actualSlateAndNodeTree: true,
      remoteCommittedBlob: true,
      localUncommittedTextRetained: true,
      selectionRebased: true,
      editorMounts: mounts,
      genericConcurrentBlobMergeImplemented: false,
    });
  } finally {
    stop();
    await act(async () => root.unmount());
    host.remove();
    editor.disconnectNodeTree();
    editor.undoManager.destroy();
    peer.dispose();
    peer.doc.destroy();
    source.dispose();
    source.doc.destroy();
    await net.close();
    f.cleanup();
  }
}, 20000);

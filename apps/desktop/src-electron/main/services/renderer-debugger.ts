type MessageListener = (method: string, params: unknown) => void;
interface DebuggerTarget {
  isDestroyed(): boolean;
  isDevToolsOpened(): boolean;
  debugger: {
    isAttached(): boolean;
    attach(version?: string): void;
    detach(): void;
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
    on(
      event: "message",
      listener: (event: Electron.Event, method: string, params: unknown) => void
    ): unknown;
    once(event: "detach", listener: () => void): unknown;
    removeListener(
      event: "message",
      listener: (event: Electron.Event, method: string, params: unknown) => void
    ): unknown;
  };
}
interface Client {
  message: Set<MessageListener>;
  detached: Set<() => void>;
}
interface Connection {
  clients: Map<string, Client>;
  alive: boolean;
}
const connections = new WeakMap<DebuggerTarget, Connection>();

/** Media 与 Profiler 共享本进程拥有的连接，不接管 DevTools 或外部调试器。 */
export function acquireRendererDebugger(contents: DebuggerTarget, owner: "media" | "profiler") {
  if (contents.isDestroyed()) throw new Error("target-gone");
  let connection = connections.get(contents);
  if (connection && !contents.debugger.isAttached()) connection.alive = false;
  if (!connection?.alive) {
    if (contents.debugger.isAttached() || contents.isDevToolsOpened())
      throw new Error("debugger-busy");
    contents.debugger.attach("1.3");
    connection = { clients: new Map(), alive: true };
    connections.set(contents, connection);
    const current = connection;
    const message = (_event: Electron.Event, method: string, params: unknown) => {
      for (const client of current.clients.values())
        for (const listener of client.message) listener(method, params);
    };
    contents.debugger.on("message", message);
    contents.debugger.once("detach", () => {
      current.alive = false;
      contents.debugger.removeListener("message", message);
      for (const client of current.clients.values())
        for (const listener of client.detached) listener();
    });
  }
  if (connection.clients.has(owner)) throw new Error("debugger-busy");
  const current = connection;
  const client: Client = { message: new Set(), detached: new Set() };
  current.clients.set(owner, client);
  let released = false;
  const alive = () =>
    !released &&
    current.alive &&
    !contents.isDestroyed() &&
    contents.debugger.isAttached() &&
    connections.get(contents) === current;
  return {
    alive,
    async send(method: string, params?: Record<string, unknown>): Promise<unknown> {
      if (!alive()) throw new Error("target-detached");
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          contents.debugger.sendCommand(method, params),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("debugger-command-timeout")), 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    onMessage(listener: MessageListener) {
      client.message.add(listener);
      return () => client.message.delete(listener);
    },
    onDetach(listener: () => void) {
      client.detached.add(listener);
      return () => client.detached.delete(listener);
    },
    release() {
      if (released) return;
      released = true;
      current.clients.delete(owner);
      client.message.clear();
      client.detached.clear();
      if (
        !current.clients.size &&
        current.alive &&
        !contents.isDestroyed() &&
        contents.debugger.isAttached() &&
        connections.get(contents) === current
      )
        contents.debugger.detach();
    },
  };
}

export type RendererDebuggerLease = ReturnType<typeof acquireRendererDebugger>;

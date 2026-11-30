interface AgentClient {
  once(event: "destroyed" | "render-process-gone", listener: () => void): unknown;
  removeListener(event: "destroyed" | "render-process-gone", listener: () => void): unknown;
}

interface Observation {
  listeners: Set<() => void>;
  detach(): void;
}
const clients = new WeakMap<AgentClient, Observation>();

/** A window can own many Agent sessions; keep one physical close observer per client. */
export function observeAgentClientClosure(client: AgentClient, listener: () => void): () => void {
  let observation = clients.get(client);
  if (!observation) {
    const listeners = new Set<() => void>();
    const notify = () => {
      for (const callback of [...listeners]) {
        try {
          callback();
        } catch (error) {
          console.error("Agent 客户端关闭观察者失败", error);
        }
      }
    };
    const destroyed = () => {
      client.removeListener("render-process-gone", gone);
      clients.delete(client);
      notify();
      listeners.clear();
    };
    const gone = () => {
      client.once("render-process-gone", gone);
      notify();
    };
    client.once("destroyed", destroyed);
    client.once("render-process-gone", gone);
    const state: Observation = {
      listeners,
      detach: () => {
        client.removeListener("destroyed", destroyed);
        client.removeListener("render-process-gone", gone);
        if (clients.get(client) === state) clients.delete(client);
      },
    };
    clients.set(client, state);
    observation = state;
  }
  const subscribed = observation;
  subscribed.listeners.add(listener);
  return () => {
    subscribed.listeners.delete(listener);
    if (!subscribed.listeners.size) subscribed.detach();
  };
}

/**
 * 应用上下文注册表：feature 在视图挂载时登记「当前详情」提供器（待办详情、日程详情等），
 * get_current_context 工具聚合它们 + 页面栈 + 活跃编辑会话交给 AI。
 * 模式对齐 toolRegistry 的 scoped 注册：渲染进程内存单例，React 外可直接读取。
 */

export interface AppContextSnapshot {
  key: string;
  label: string;
  data: unknown;
}

export interface AppContextProvider {
  label: string;
  /** 返回 JSON-able 快照；null / undefined 表示当前不可用（聚合时省略） */
  provide: () => unknown;
}

interface StoredProvider {
  id: symbol;
  provider: AppContextProvider;
}

const providers = new Map<string, StoredProvider[]>();

export function registerAppContextProvider(key: string, provider: AppContextProvider): () => void {
  const entry: StoredProvider = { id: Symbol(key), provider };
  const list = providers.get(key) ?? [];
  providers.set(key, [...list, entry]);
  return () => {
    const current = providers.get(key);
    if (!current) return;
    const next = current.filter(item => item.id !== entry.id);
    if (next.length > 0) providers.set(key, next);
    else providers.delete(key);
  };
}

export function unregisterAppContextProvider(key: string): void {
  providers.delete(key);
}

/** 聚合当前全部上下文；同 key 取最近登记且返回非空的提供器，单个抛错只跳过自身 */
export function collectAppContext(): AppContextSnapshot[] {
  const snapshots: AppContextSnapshot[] = [];
  for (const [key, list] of providers) {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const { provider } = list[index];
      try {
        const data = provider.provide();
        if (data == null) continue;
        snapshots.push({ key, label: provider.label, data });
        break;
      } catch (error) {
        console.warn("[AppContext] provider failed", { key, error });
      }
    }
  }
  return snapshots;
}

import { useEffect, useReducer, useRef } from "react";
import { getAssistView } from "./assistViews";
import { nextDormancyAt, selectDormant, type AssistEntry } from "./assistStack";

const limitOf = (view: string) => getAssistView(view)?.keepCovered;

/**
 * 被盖住的保活视图（keepCovered）按数量与时长收回：返回该卸载的栈项 key。
 * 回到栈顶或离开栈即解除休眠；休眠项回到栈顶时按栈里的参数重建。
 */
export function useCoveredDormancy(stack: readonly AssistEntry[]): ReadonlySet<number> {
  const coveredSince = useRef(new Map<number, number>());
  const dormant = useRef<ReadonlySet<number>>(new Set());
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    const since = coveredSince.current;
    const covered = new Set(stack.slice(0, -1).map(entry => entry.key));
    for (const key of since.keys()) if (!covered.has(key)) since.delete(key);
    for (const key of covered) if (!since.has(key)) since.set(key, Date.now());

    const settle = () => {
      const kept = [...dormant.current].filter(key => covered.has(key));
      const next = new Set(kept);
      for (const key of selectDormant(stack, since, next, Date.now(), limitOf)) next.add(key);
      if (next.size === dormant.current.size && kept.length === dormant.current.size) return;
      dormant.current = next;
      rerender();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      settle();
      const at = nextDormancyAt(stack, since, dormant.current, limitOf);
      if (at !== undefined) timer = setTimeout(run, Math.max(0, at - Date.now()));
    };
    run();
    return () => clearTimeout(timer);
  }, [stack]);

  return dormant.current;
}

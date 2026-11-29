import { useEffect, useMemo, useState, type RefObject } from "react";
import { useMemoizedFn } from "ahooks";
import type { VisibleProjectTreeRow } from "./visibleProjectTree";

const TRANSITION_MS = 150;
interface LeavingRow {
  row: VisibleProjectTreeRow;
  before?: string;
}
interface Transition {
  source: VisibleProjectTreeRow[];
  leaving: LeavingRow[];
  entering: ReadonlySet<string>;
  starting: boolean;
  version: number;
}

export function useAnimatedProjectTreeRows(
  desired: VisibleProjectTreeRow[],
  elements: RefObject<Map<string, HTMLElement>>,
  viewport: RefObject<HTMLElement | null>
) {
  const [transition, setTransition] = useState<Transition>({
    source: desired,
    leaving: [],
    entering: new Set(),
    starting: false,
    version: 0,
  });
  if (transition.source !== desired) {
    const desiredKeys = new Set(desired.map(row => row.key));
    const previousKeys = new Set(transition.source.map(row => row.key));
    const changed =
      desired.length !== transition.source.length ||
      desired.some((row, index) => row.key !== transition.source[index]?.key);
    const animate =
      changed &&
      transition.source.length > 0 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
      !viewport.current?.closest("[data-morph], [data-page-preparing]");
    const leaving: LeavingRow[] = [];
    let before: string | undefined;
    if (animate) {
      for (let index = transition.source.length - 1; index >= 0; index--) {
        const row = transition.source[index];
        if (desiredKeys.has(row.key)) before = row.key;
        else if (elements.current.has(row.key)) leaving.unshift({ row, before });
      }
      for (const old of transition.leaving) {
        if (!desiredKeys.has(old.row.key) && !leaving.some(entry => entry.row.key === old.row.key))
          leaving.push(old);
      }
    }
    setTransition({
      source: desired,
      leaving: changed ? leaving : transition.leaving,
      entering: animate
        ? new Set(
            desired
              .filter(
                row =>
                  !previousKeys.has(row.key) &&
                  !transition.leaving.some(old => old.row.key === row.key)
              )
              .map(row => row.key)
          )
        : changed
          ? new Set()
          : transition.entering,
      starting: animate || (!changed && transition.starting),
      version: transition.version + Number(changed),
    });
  }
  useEffect(() => {
    if (!transition.leaving.length && !transition.entering.size) return;
    const version = transition.version;
    const raf = requestAnimationFrame(() =>
      setTransition(current =>
        current.version === version ? { ...current, starting: false } : current
      )
    );
    const timer = window.setTimeout(
      () =>
        setTransition(current =>
          current.version === version
            ? { ...current, leaving: [], entering: new Set(), starting: false }
            : current
        ),
      TRANSITION_MS
    );
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [transition.version]);
  const finish = useMemoizedFn((key: string) =>
    setTransition(current =>
      current.leaving.some(entry => entry.row.key === key)
        ? { ...current, leaving: current.leaving.filter(entry => entry.row.key !== key) }
        : current
    )
  );
  const grouped = new Map<string | undefined, VisibleProjectTreeRow[]>();
  for (const entry of transition.leaving) {
    const key = desired.some(row => row.key === entry.before) ? entry.before : undefined;
    const group = grouped.get(key) ?? [];
    group.push(entry.row);
    grouped.set(key, group);
  }
  const rows = transition.leaving.length
    ? desired
        .flatMap(row => [...(grouped.get(row.key) ?? []), row])
        .concat(grouped.get(undefined) ?? [])
    : desired;
  const leaving = useMemo(
    () => new Set(transition.leaving.map(entry => entry.row.key)),
    [transition.leaving]
  );
  return {
    rows,
    entering: transition.entering,
    leaving,
    finish,
    durationMs: TRANSITION_MS,
    collapsed: (key: string) =>
      leaving.has(key) || (transition.starting && transition.entering.has(key)),
  };
}

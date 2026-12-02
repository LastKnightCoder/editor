import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoList } from "@tau/plugins";
import { callPluginVideo } from "@/commands/plugin-video";
import { videoSelectionFailureText } from "@/services/video-selector.binding";
import type { OnlineVideoSelection } from "./useOnlineVideoResolver";

/** 入口提供的批量写入目标：start 在第一次添加前调用一次（如建合集文档），返回逐个写入的函数。 */
export interface OnlineVideoBatchTarget {
  start(
    list: VideoList
  ): Promise<(selection: OnlineVideoSelection, index: number) => Promise<void>>;
  /** 用户结束批量（全部成功、停止或关闭）时调用；added 为成功写入数。 */
  finish(added: number): void;
}

export type OnlineVideoBatchStatus = "pending" | "resolving" | "done" | "failed";

export interface OnlineVideoBatchRow {
  status: OnlineVideoBatchStatus;
  error?: string;
}

/** 按列表顺序逐个 resolve 并写入；B 站等平台对并发请求限流，顺序执行也保证写入顺序。 */
export function useOnlineVideoBatch(
  providerId: string,
  providerName: string,
  target: OnlineVideoBatchTarget | undefined
) {
  const [rows, setRows] = useState<ReadonlyMap<number, OnlineVideoBatchRow>>(new Map());
  const [running, setRunning] = useState(false);
  const write = useRef<Awaited<ReturnType<OnlineVideoBatchTarget["start"]>> | null>(null);
  const controller = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const added = useRef(0);
  const finished = useRef(false);
  const completed = useRef(new Set<number>());

  useEffect(
    () => () => {
      const current = controller.current;
      controller.current = null;
      current?.abort();
    },
    []
  );

  const update = (index: number, row: OnlineVideoBatchRow) =>
    setRows(prev => new Map(prev).set(index, row));

  const finish = useCallback(() => {
    if (controller.current || finished.current) return;
    finished.current = true;
    target?.finish(added.current);
  }, [target]);

  const run = useCallback(
    async (list: VideoList, indexes: readonly number[]) => {
      if (!target || controller.current || finished.current) return;
      const pending = [...new Set(indexes)]
        .filter(index => !completed.current.has(index))
        .sort((a, b) => a - b);
      if (!pending.length) return;
      const current = new AbortController();
      controller.current = current;
      const active = () => controller.current === current;
      stopped.current = false;
      setRunning(true);
      setRows(prev => {
        const next = new Map(prev);
        for (const index of pending) next.set(index, { status: "pending" });
        return next;
      });
      let failed = false;
      try {
        const writer = write.current ?? (await target.start(list));
        if (!active()) return;
        write.current = writer;
        for (const index of pending) {
          if (current.signal.aborted) break;
          update(index, { status: "resolving" });
          try {
            const item = list.items[index];
            const info = await callPluginVideo(
              { kind: "resolve", pluginId: providerId, url: item.url },
              current.signal
            );
            if (!active() || current.signal.aborted) break;
            const variant = info.variants[info.defaultVariant ?? 0] ?? info.variants[0];
            await writer(
              {
                url: item.url,
                providerId,
                providerName,
                title: info.title,
                cover: info.cover ?? item.cover,
                ref: variant.ref,
              },
              index
            );
            if (!active()) return;
            completed.current.add(index);
            added.current += 1;
            update(index, { status: "done" });
          } catch (error) {
            if (!active()) return;
            if (current.signal.aborted) {
              update(index, { status: "pending" });
              break;
            }
            failed = true;
            update(index, { status: "failed", error: videoSelectionFailureText(error) });
          }
        }
      } catch (error) {
        if (!active()) return;
        failed = true;
        const text = videoSelectionFailureText(error);
        for (const index of pending) update(index, { status: "failed", error: text });
      } finally {
        if (active()) {
          controller.current = null;
          setRunning(false);
          if (stopped.current || !failed) finish();
        }
      }
    },
    [providerId, providerName, target, finish]
  );

  const stop = useCallback(() => {
    stopped.current = true;
    controller.current?.abort();
  }, []);

  const reset = useCallback(() => {
    const current = controller.current;
    controller.current = null;
    current?.abort();
    write.current = null;
    added.current = 0;
    finished.current = false;
    completed.current = new Set();
    setRows(new Map());
    setRunning(false);
  }, []);

  return { rows, running, run, stop, finish, reset };
}

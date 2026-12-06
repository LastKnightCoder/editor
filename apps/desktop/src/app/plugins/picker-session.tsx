import { useCallback, useEffect, useMemo, type ReactNode } from "react";
import { VideoHostFailure } from "../../../shared/video-host-failure";

/** 提交锁归宿主，插件只管理自身解析或登录期间的锁。 */
export function usePickerSession<T>(
  owner: unknown,
  setLocked: ((locked: boolean) => void) | undefined,
  onConfirm: (selection: T) => void | Promise<void>,
  onCancel: () => void
) {
  const session = useMemo(() => ({ active: true, pending: false, pluginLocked: false }), [owner]);
  const publish = useCallback(() => {
    if (session.active) setLocked?.(session.pending || session.pluginLocked);
  }, [session, setLocked]);

  useEffect(() => {
    session.active = true;
    return () => {
      session.active = false;
      setLocked?.(false);
    };
  }, [session, setLocked]);

  const lock = useCallback(
    (locked: boolean) => {
      session.pluginLocked = locked;
      publish();
    },
    [session, publish]
  );
  const release = useCallback(() => lock(false), [lock]);
  const confirm = useCallback(
    async (selection: T) => {
      if (!session.active)
        throw new VideoHostFailure("requestCancelled", {}, { name: "AbortError" });
      if (session.pending) throw new VideoHostFailure("requestDuplicate");
      session.pending = true;
      publish();
      try {
        await onConfirm(selection);
      } finally {
        session.pending = false;
        publish();
      }
    },
    [session, publish, onConfirm]
  );
  const cancel = useCallback(() => {
    if (session.active && !session.pending && !session.pluginLocked) onCancel();
  }, [session, onCancel]);

  return { confirm, cancel, lock, release };
}

export function PickerLifetime({ release, children }: { release(): void; children: ReactNode }) {
  useEffect(() => release, [release]);
  return children;
}

type SourceEntry = {
  source: WeakRef<AbortSignal> | AbortSignal;
  listener: () => void;
};

type LinkState = {
  cleaned: boolean;
  pinnedSignal: AbortSignal | undefined;
  entries: SourceEntry[];
};

const controllers = new WeakMap<AbortSignal, AbortController>();

const registry =
  typeof FinalizationRegistry === "function"
    ? new FinalizationRegistry<() => void>(cleanup => {
        cleanup();
      })
    : null;

const hasWeakRef = typeof WeakRef === "function";
const protoAddEventListener = EventTarget.prototype.addEventListener;
const protoRemoveEventListener = EventTarget.prototype.removeEventListener;
const onAbortDescriptor =
  typeof AbortSignal !== "undefined"
    ? Object.getOwnPropertyDescriptor(AbortSignal.prototype, "onabort")
    : undefined;

function derefSource(source: WeakRef<AbortSignal> | AbortSignal): AbortSignal | undefined {
  return hasWeakRef && source instanceof WeakRef ? source.deref() : (source as AbortSignal);
}

function extractCapture(options?: boolean | AddEventListenerOptions): boolean {
  return typeof options === "boolean" ? options : Boolean(options?.capture);
}

// 顶层工厂隔离闭包上下文，避免 cleanup 意外持有 signal 或 controller 的强引用导致无法 GC
function createCleanup(state: LinkState): () => void {
  const cleanup = () => {
    if (state.cleaned) return;
    state.cleaned = true;
    state.pinnedSignal = undefined;
    registry?.unregister(cleanup);
    for (const entry of state.entries) {
      derefSource(entry.source)?.removeEventListener("abort", entry.listener);
    }
    state.entries.length = 0;
  };
  return cleanup;
}

function createSourceListener(
  sourceRef: WeakRef<AbortSignal> | AbortSignal,
  signalRef: WeakRef<AbortSignal> | null,
  state: LinkState,
  cleanup: () => void
): () => void {
  return () => {
    const reason = derefSource(sourceRef)?.reason;
    const target = signalRef ? signalRef.deref() : state.pinnedSignal;
    cleanup();
    if (!target) return;
    const controller = controllers.get(target);
    controllers.delete(target);
    controller?.abort(reason);
  };
}

// 遵循 WHATWG 语义：存在活跃 abort 监听时临时保活组合信号，监听移除或触发后恢复可回收状态
function attachListenerPinning(
  signal: AbortSignal,
  signalRef: WeakRef<AbortSignal>,
  state: LinkState
): void {
  const bubbleListeners = new Set<EventListenerOrEventListenerObject>();
  const captureListeners = new Set<EventListenerOrEventListenerObject>();
  let hasOnAbort = false;

  const syncPin = () => {
    if (state.cleaned) {
      state.pinnedSignal = undefined;
      return;
    }
    const active = hasOnAbort || bubbleListeners.size > 0 || captureListeners.size > 0;
    state.pinnedSignal = active ? signalRef.deref() : undefined;
  };

  signal.addEventListener = function addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) {
    protoAddEventListener.call(this, type, listener, options);
    if (type !== "abort" || !listener || state.cleaned) return;
    const optionSignal =
      typeof options === "object" && options !== null ? options.signal : undefined;
    if (optionSignal?.aborted) return;

    const bucket = extractCapture(options) ? captureListeners : bubbleListeners;
    if (!bucket.has(listener)) {
      bucket.add(listener);
      syncPin();
      optionSignal?.addEventListener(
        "abort",
        () => {
          bucket.delete(listener);
          syncPin();
        },
        { once: true }
      );
    }
  };

  signal.removeEventListener = function removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) {
    protoRemoveEventListener.call(this, type, listener, options);
    if (type !== "abort" || !listener) return;
    const bucket = extractCapture(options) ? captureListeners : bubbleListeners;
    if (bucket.delete(listener)) {
      syncPin();
    }
  };

  if (onAbortDescriptor?.get && onAbortDescriptor?.set) {
    const { get, set } = onAbortDescriptor;
    Object.defineProperty(signal, "onabort", {
      configurable: true,
      enumerable: onAbortDescriptor.enumerable ?? true,
      get() {
        return get.call(this);
      },
      set(value: ((this: AbortSignal, ev: Event) => unknown) | null) {
        set.call(this, value);
        hasOnAbort = typeof value === "function";
        syncPin();
      },
    });
  }
}

export function abortSignalAny(signals: Iterable<AbortSignal>): AbortSignal {
  const uniqueSources: AbortSignal[] = [];
  const seen = new Set<AbortSignal>();

  for (const source of signals) {
    if (!(source instanceof AbortSignal)) {
      throw new TypeError("AbortSignal.any requires an iterable of AbortSignal instances");
    }
    if (source.aborted) {
      const abortedController = new AbortController();
      abortedController.abort(source.reason);
      return abortedController.signal;
    }
    if (!seen.has(source)) {
      seen.add(source);
      uniqueSources.push(source);
    }
  }

  const controller = new AbortController();
  const signal = controller.signal;
  if (uniqueSources.length === 0) {
    return signal;
  }

  controllers.set(signal, controller);
  const signalRef = hasWeakRef ? new WeakRef(signal) : null;
  const state: LinkState = {
    cleaned: false,
    pinnedSignal: signalRef ? undefined : signal,
    entries: [],
  };
  const cleanup = createCleanup(state);

  for (const source of uniqueSources) {
    const sourceRef = hasWeakRef ? new WeakRef(source) : source;
    const listener = createSourceListener(sourceRef, signalRef, state, cleanup);
    state.entries.push({ source: sourceRef, listener });
    source.addEventListener("abort", listener, { once: true });
  }

  if (signalRef) {
    attachListenerPinning(signal, signalRef, state);
    registry?.register(signal, cleanup, cleanup);
  }

  return signal;
}

export function installAbortSignalAnyPolyfill(
  target: typeof AbortSignal | undefined = globalThis.AbortSignal
): boolean {
  if (!target || typeof target.any === "function") {
    return false;
  }
  Object.defineProperty(target, "any", {
    configurable: true,
    writable: true,
    value: abortSignalAny,
  });
  return true;
}

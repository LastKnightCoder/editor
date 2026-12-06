import { useContext, useEffect, useRef } from "react";
import { PageViewportContext } from "@/page/viewport";
import { registerAppContextProvider } from "@/services/app-context";

/** 视图挂载期间登记一个应用上下文提供器；保活隐藏时返回 null，不覆盖前台同类页面 */
export function useAppContextProvider(key: string, label: string, provide: () => unknown) {
  const viewport = useContext(PageViewportContext);
  const ref = useRef({ label, provide, viewport });
  ref.current = { label, provide, viewport };

  useEffect(() => {
    return registerAppContextProvider(key, {
      get label() {
        return ref.current.label;
      },
      provide: () => (ref.current.viewport?.active === false ? null : ref.current.provide()),
    });
  }, [key]);
}

import { usePage } from "@/page/PageProvider";
import { usePageKeydown } from "@/page/usePageKeydown";

/**
 * 页面级单键快捷键守卫：
 * 仅在对应页面处于栈顶、无修饰键、未在输入法组词、焦点不在可编辑控件、且无模态弹窗/菜单展开时派发。
 */
export function usePageShortcuts(
  pageKey: string,
  handler: (event: KeyboardEvent) => void,
  enabled = true
) {
  const { navigator } = usePage();
  usePageKeydown(event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (navigator.current()?.key !== pageKey) return;
    handler(event);
  }, enabled);
}

import type { FoliateViewElement } from "@tau/epub-engine";

export async function initializeEbookLocation(
  view: FoliateViewElement,
  cfi: string | null | undefined,
  progress: number
) {
  const sections = view.book?.sections ?? [];
  if (cfi) {
    try {
      const resolved = view.resolveCFI(cfi);
      if (
        resolved &&
        resolved.index >= 0 &&
        resolved.index < sections.length &&
        sections[resolved.index].linear !== "no"
      ) {
        await view.init({ lastLocation: cfi });
        if (view.renderer?.getContents().length) return;
      }
    } catch {
      // 旧章节或 DOM 路径失效时，按原阅读进度恢复到有效正文。
    }
  }
  await view.init({ showTextStart: true });
  if (progress > 0 && progress < 1) await view.goTo({ fraction: progress });
  if (!view.renderer?.getContents().length) throw new Error("电子书没有可读取的章节");
}

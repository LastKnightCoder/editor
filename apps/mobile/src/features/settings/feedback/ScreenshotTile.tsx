// 已选截图的缩略图（压缩后已暂存到 Rust）：表单里 64px，回复框上方收成 44px。

import { X } from "lucide-react";
import { cn } from "@tau/ui";
import { feedbackTranslator, useFeedbackI18n } from "./i18n";
import type { FeedbackImage } from "./useStagedImages";

export function ScreenshotTile({
  image,
  onRemove,
  compact = false,
}: {
  image: FeedbackImage;
  onRemove: (id: string) => void;
  compact?: boolean;
}) {
  useFeedbackI18n();
  return (
    <div className={cn("relative shrink-0", compact ? "h-[44px] w-[44px]" : "h-[64px] w-[64px]")}>
      <div className="border-line-1 bg-page h-full w-full overflow-hidden rounded-xl border">
        <img
          src={image.previewUrl}
          alt={feedbackTranslator.t("image.selected")}
          className="h-full w-full object-cover"
        />
      </div>
      <button
        type="button"
        aria-label={feedbackTranslator.t("image.remove")}
        onClick={() => onRemove(image.id)}
        className="bg-ink-1 text-ink-inverse shadow-card absolute -top-1.5 -right-1.5 grid h-5 w-5 place-items-center rounded-full transition-transform active:scale-90"
      >
        <X size={11} strokeWidth={2.4} aria-hidden="true" />
      </button>
    </div>
  );
}

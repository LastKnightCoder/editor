/**
 * 电子书插图大图灯箱：点击正文 <img> 弹出，支持缩放、复制图片、问 AI 解读图表。
 */

import { useState } from "react";
import { Copy, FilePlus2, Minus, Plus, Sparkles, X } from "lucide-react";
import { Button, IconButton } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import { ebookText, useEbookI18n } from "../../i18n";

export interface EbookLightboxImage {
  src: string;
  alt: string;
  dataBase64?: string;
  mimeType?: string;
}

export function EbookLightbox({
  image,
  insertDocTitle,
  onCopy,
  onInsertToDoc,
  onAskAi,
  onClose,
}: {
  image: EbookLightboxImage;
  insertDocTitle?: string;
  onCopy: () => void;
  onInsertToDoc?: () => void;
  onAskAi: () => void;
  onClose: () => void;
}) {
  useEbookI18n();
  const [scale, setScale] = useState(1);
  useOverlayDismiss(onClose, true);

  return (
    <div
      role="dialog"
      aria-label={image.alt || ebookText("reader.lightboxHint")}
      onClick={onClose}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/75 p-6 backdrop-blur-xs"
    >
      <div
        onClick={e => e.stopPropagation()}
        className="flex max-h-[82vh] max-w-[88vw] items-center justify-center overflow-auto"
      >
        <img
          src={image.src}
          alt={image.alt}
          style={{ transform: `scale(${scale})`, transformOrigin: "center center" }}
          className="max-h-[78vh] max-w-[84vw] rounded-[8px] object-contain transition-transform duration-150"
        />
      </div>

      {image.alt && (
        <p className="mt-3 max-w-[64ch] text-center text-[13px] text-white/85">{image.alt}</p>
      )}

      <div
        onClick={e => e.stopPropagation()}
        className="bg-surface border-line-1 shadow-float mt-4 flex items-center gap-1.5 rounded-full border px-2.5 py-1.5"
      >
        <IconButton
          title="-"
          onClick={() => setScale(s => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
          className="size-7 rounded-full"
        >
          <Minus size={14} />
        </IconButton>
        <span className="text-tau-micro text-ink-2 w-11 text-center tabular-nums">
          {Math.round(scale * 100)}%
        </span>
        <IconButton
          title="+"
          onClick={() => setScale(s => Math.min(3, Number((s + 0.25).toFixed(2))))}
          className="size-7 rounded-full"
        >
          <Plus size={14} />
        </IconButton>
        <span className="bg-line-1 mx-1 h-4 w-px" />
        <Button variant="ghost" size="sm" icon={Copy} onClick={onCopy}>
          {ebookText("reader.copyImage")}
        </Button>
        {onInsertToDoc && insertDocTitle && (
          <Button variant="ghost" size="sm" icon={FilePlus2} onClick={onInsertToDoc}>
            {ebookText("reader.insertImage", { title: insertDocTitle })}
          </Button>
        )}
        <Button variant="primary" size="sm" icon={Sparkles} onClick={onAskAi}>
          {ebookText("reader.askImage")}
        </Button>
        <IconButton title="Esc" onClick={onClose} className="size-7 rounded-full">
          <X size={14} />
        </IconButton>
      </div>
    </div>
  );
}

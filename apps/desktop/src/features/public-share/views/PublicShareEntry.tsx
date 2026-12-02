/**
 * 文档入口：「更多」菜单项打开发布面板，标题旁的小标记显示已公开状态并可点开同一面板。
 * 设置 › 功能里关掉「公开分享」时两者都不出现。
 */
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Globe } from "lucide-react";
import { useFeatureEnabled } from "@/app/featureQueries";
import type { PublicShareTarget } from "@/types/public-share";
import { usePublicShareI18n } from "../i18n";
import { usePublicShareStatus } from "../queries";
import { PublicShareDialog } from "./PublicShareDialog";

export function usePublicShareDialog(beforeReview?: () => Promise<unknown>): {
  open: (target: PublicShareTarget) => void;
  dialog: ReactNode;
} {
  const [target, setTarget] = useState<PublicShareTarget | null>(null);
  const [open, setOpen] = useState(false);
  const show = useCallback((next: PublicShareTarget) => {
    setTarget(next);
    setOpen(true);
  }, []);
  const dialog = target ? (
    <PublicShareDialog
      target={target}
      open={open}
      onOpenChange={setOpen}
      beforeReview={beforeReview}
    />
  ) : null;
  return { open: show, dialog };
}

/** 菜单项文案与图标，功能关掉时为 null；各功能域按自己的菜单组件渲染。 */
export function usePublicShareMenuLabel(target: PublicShareTarget | null) {
  const { t } = usePublicShareI18n();
  const enabled = useFeatureEnabled("public-share");
  const { data } = usePublicShareStatus(enabled ? target : null);
  const published = Boolean(data?.share);
  return useMemo(
    () => (enabled ? { label: t(published ? "menu.update" : "menu.entry"), icon: Globe } : null),
    [enabled, published, t]
  );
}

export function PublicShareMark({
  target,
  onOpen,
}: {
  target: PublicShareTarget | null;
  onOpen: () => void;
}) {
  const { t } = usePublicShareI18n();
  const enabled = useFeatureEnabled("public-share");
  const { data } = usePublicShareStatus(enabled ? target : null);
  const share = data?.share;
  if (!enabled || !share) return null;
  const disabled = share.moderation.state === "disabled";
  const label = disabled
    ? t("mark.disabled")
    : data.modified
      ? t("mark.modified")
      : t("mark.public");
  return (
    <button
      type="button"
      onClick={onOpen}
      title={t("mark.open")}
      className={
        "rounded-tau-sm hover:bg-hover inline-flex shrink-0 items-center gap-1 px-1 py-0.5 text-[11.5px] transition-colors " +
        (disabled ? "text-danger" : "text-ok")
      }
    >
      <Globe className="size-3" strokeWidth={1.75} aria-hidden />
      <span>{label}</span>
    </button>
  );
}

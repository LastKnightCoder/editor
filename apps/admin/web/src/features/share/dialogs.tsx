import { useState, type ReactNode } from "react";
import { ChevronDown, TriangleAlert } from "lucide-react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  Input,
  Menu,
  Radio,
  RadioGroup,
  Textarea,
} from "@tau/ui";
import type { AdminShareDetail, AdminSpaceDetail } from "@tau/share-cloudflare/contracts";
import { errorMessage } from "../../api";
import { sharePath, useShareAction } from "./queries";

const REASON_MAX = 500;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-tau-sm text-ink-2 font-medium">{label}</span>
      {children}
    </label>
  );
}

function ReasonInput({
  value,
  onChange,
  label = "原因",
  placeholder = "必填，会进入处置记录",
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
}) {
  return (
    <Field label={label}>
      <Input
        value={value}
        maxLength={REASON_MAX}
        placeholder={placeholder}
        onChange={event => onChange(event.target.value)}
      />
    </Field>
  );
}

/** 处置弹窗共用骨架：原因必填，失败原因留在弹窗内 */
function ActionDialog({
  open,
  onOpenChange,
  title,
  context,
  confirmLabel,
  danger,
  canSubmit,
  pending,
  error,
  onConfirm,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  context?: string;
  confirmLabel: string;
  danger?: boolean;
  canSubmit: boolean;
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={next => !pending && onOpenChange(next)}
      title={title}
      context={context}
      locked={pending}
      footer={
        <>
          <Button variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            disabled={!canSubmit}
            loading={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <DialogBody className="flex flex-col gap-4">
        {children}
        {error ? (
          <p role="alert" className="text-tau-sm text-danger">
            {errorMessage(error)}
          </p>
        ) : null}
      </DialogBody>
    </Dialog>
  );
}

const DISABLE_REASONS = [
  "涉嫌侵犯他人版权",
  "违法或有害内容",
  "垃圾信息或诈骗",
  "泄露他人隐私",
] as const;

export function DisableShareDialog({
  share,
  open,
  onOpenChange,
}: {
  share: AdminShareDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [preset, setPreset] = useState<string>(DISABLE_REASONS[0]);
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const [keep, setKeep] = useState(true);
  const action = useShareAction(
    () => sharePath.disable(share.shareId),
    () => ({
      reason: preset === "other" ? custom.trim() : preset,
      ...(note.trim() ? { note: note.trim() } : {}),
      keepReviewMaterial: keep,
    })
  );
  const reason = preset === "other" ? custom.trim() : preset;
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`停止公开 ${share.shareId}？`}
      context={share.title}
      confirmLabel="停止公开"
      danger
      canSubmit={!!reason}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <p className="text-tau-sm text-ink-2 leading-[1.7]">
        正文和它引用的图片、插件请求随即被拒绝，最长 60
        秒内各地缓存全部生效。作者会在客户端看到「已被平台停用」和下方原因；作者更新不会解除。
      </p>
      <Field label="原因（作者可见）">
        <Menu
          trigger={
            <Button className="justify-between">
              {preset === "other" ? "其他原因" : preset}
              <ChevronDown size={13} className="text-ink-3" />
            </Button>
          }
        >
          <Menu.RadioGroup value={preset} onValueChange={setPreset}>
            {DISABLE_REASONS.map(item => (
              <Menu.RadioItem key={item} value={item}>
                {item}
              </Menu.RadioItem>
            ))}
            <Menu.RadioItem value="other">其他原因</Menu.RadioItem>
          </Menu.RadioGroup>
        </Menu>
      </Field>
      {preset === "other" && (
        <ReasonInput value={custom} onChange={setCustom} label="填写原因（作者可见）" />
      )}
      <Field label="内部备注（仅后台可见）">
        <Textarea value={note} maxLength={2000} onChange={event => setNote(event.target.value)} />
      </Field>
      <Checkbox
        label="保留复核材料 90 天，到期后与正常回收一并删除"
        checked={keep}
        onChange={event => setKeep(event.target.checked)}
      />
    </ActionDialog>
  );
}

function StateRows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="border-line-1 rounded-tau-md grid grid-cols-[88px_1fr] gap-x-3 gap-y-2 border px-4 py-3">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-tau-sm text-ink-3">{label}</dt>
          <dd className="text-tau-sm text-ink-1">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="border-line-1 rounded-tau-md text-tau-sm text-ink-2 flex gap-2 border px-3 py-2.5 leading-[1.7]">
      <TriangleAlert size={15} className="text-warn mt-[3px] shrink-0" />
      <span>{children}</span>
    </p>
  );
}

export function RestoreShareDialog({
  share,
  open,
  onOpenChange,
}: {
  share: AdminShareDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const action = useShareAction(
    () => sharePath.restore(share.shareId),
    () => ({ reason: reason.trim() })
  );
  const blocked = share.authorState === "cancelled" || share.spaceState === "banned";
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`恢复 ${share.shareId} 的平台许可？`}
      context={share.title}
      confirmLabel="恢复许可"
      canSubmit={!!reason.trim()}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <StateRows
        rows={[
          ["作者", share.authorState === "active" ? "分享中" : "已取消"],
          [
            "平台许可",
            <>
              停用 → <b>允许</b>
            </>,
          ],
          ["空间", share.spaceState === "active" ? "正常" : "已封禁"],
        ]}
      />
      {blocked && (
        <Warning>
          {share.authorState === "cancelled" ? "作者已经取消这条分享，" : "所在空间仍被封禁，"}
          恢复许可后链接<b>仍然无法访问</b>，只撤销平台的停用记录。
        </Warning>
      )}
      <ReasonInput value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function DismissReportsDialog({
  shareId,
  title,
  open,
  onOpenChange,
}: {
  shareId: string;
  title: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const action = useShareAction(
    () => sharePath.dismiss(shareId),
    () => ({ reason: reason.trim() })
  );
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`驳回 ${shareId} 的举报？`}
      context={title ?? undefined}
      confirmLabel="驳回"
      canSubmit={!!reason.trim()}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <p className="text-tau-sm text-ink-2">同一分享的举报一并离开待处理队列，分享状态不变。</p>
      <ReasonInput value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function BanSpaceDialog({
  space,
  open,
  onOpenChange,
}: {
  space: AdminSpaceDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [scope, setScope] = useState<"all" | "new">("all");
  const [reason, setReason] = useState("");
  const [restrict, setRestrict] = useState(false);
  const action = useShareAction(
    () => sharePath.ban(space.spaceId),
    () => ({ reason: reason.trim(), disableShares: scope === "all", restrictDevices: restrict })
  );
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`封禁空间 ${space.spaceId}？`}
      confirmLabel="封禁"
      danger
      canSubmit={!!reason.trim()}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <p className="text-tau-sm text-ink-2">
        该空间有 {space.shareCount} 条分享、{space.devices.length}{" "}
        台已授权设备。封禁后这些设备都无法再发布或更新。
      </p>
      <RadioGroup label="处置范围" value={scope} onValueChange={setScope} orientation="vertical">
        <Radio
          value="all"
          label="拒绝新发布，并停止公开全部现有分享"
          description={`${space.shareCount} 条一并停用，各自记录原因`}
        />
        <Radio value="new" label="只拒绝新发布" description="现有分享保持当前状态，可逐条处理" />
      </RadioGroup>
      <ReasonInput value={reason} onChange={setReason} />
      <Checkbox
        label="同时限制这些设备新建分享空间"
        checked={restrict}
        onChange={event => setRestrict(event.target.checked)}
      />
    </ActionDialog>
  );
}

export function UnbanSpaceDialog({
  space,
  open,
  onOpenChange,
}: {
  space: AdminSpaceDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const action = useShareAction(
    () => sharePath.unban(space.spaceId),
    () => ({ reason: reason.trim() })
  );
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`解除封禁 ${space.spaceId}？`}
      confirmLabel="解除封禁"
      canSubmit={!!reason.trim()}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <Warning>解除封禁只恢复发布能力；随封禁停用的分享保持停用，需要逐条恢复许可。</Warning>
      <ReasonInput value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

export function UploadsDialog({
  paused,
  open,
  onOpenChange,
}: {
  paused: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState("");
  const action = useShareAction(
    () => sharePath.uploads(),
    () => ({ paused: !paused, reason: reason.trim() })
  );
  return (
    <ActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title={paused ? "恢复接收新上传？" : "暂停接收新上传？"}
      confirmLabel={paused ? "恢复接收" : "暂停接收"}
      danger={!paused}
      canSubmit={!!reason.trim()}
      pending={action.isPending}
      error={action.error}
      onConfirm={() => action.mutate(undefined, { onSuccess: () => onOpenChange(false) })}
    >
      <p className="text-tau-sm text-ink-2">
        {paused
          ? "恢复后所有空间可以继续发布与更新。"
          : "暂停后所有空间只能查看、取消和清理，发布与更新会被拒绝。"}
      </p>
      <ReasonInput value={reason} onChange={setReason} />
    </ActionDialog>
  );
}

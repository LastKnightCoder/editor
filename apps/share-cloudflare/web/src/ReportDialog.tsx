import { useState, type FormEvent } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  FormField,
  Input,
  Radio,
  RadioGroup,
  Textarea,
  toast,
} from "@tau/ui";
import type { ReportReason } from "../../contracts";
import { submitReport } from "./api";
import { t } from "./i18n";

const REASONS: ReportReason[] = ["copyright", "illegal", "spam", "other"];
const NOTE_MAX = 2000;
const CONTACT_MAX = 200;

/** 页脚「举报」的应用内浮层；不需要登录，只提交分享 ID、原因和可选说明。 */
export function ReportDialog({
  shareId,
  open,
  onOpenChange,
}: {
  shareId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState<ReportReason>("copyright");
  const [note, setNote] = useState("");
  const [contact, setContact] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setReason("copyright");
    setNote("");
    setContact("");
    setError(null);
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const outcome = await submitReport({
      shareId,
      reason,
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(contact.trim() ? { contact: contact.trim() } : {}),
    });
    setSubmitting(false);
    if (outcome === "submitted") {
      onOpenChange(false);
      toast.show("success", t("report.submitted"));
      return;
    }
    setError(
      outcome === "rateLimited"
        ? t("report.rateLimited")
        : outcome === "gone"
          ? t("report.gone")
          : t("report.failed")
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onAfterClose={reset}
      title={t("report.title")}
      size="sm"
      width={400}
      locked={submitting}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t("report.cancel")}
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => void submit()}>
            {t("report.submit")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <form className="share-report-form" onSubmit={submit}>
          <RadioGroup<ReportReason>
            label={t("report.reason")}
            value={reason}
            onValueChange={setReason}
            orientation="vertical"
          >
            {REASONS.map(item => (
              <Radio
                key={item}
                value={item}
                label={t(`report.reason.${item}`)}
                {...(item === "copyright" ? { "data-autofocus": true } : {})}
              />
            ))}
          </RadioGroup>
          <FormField label={t("report.note")}>
            {field => (
              <Textarea
                {...field}
                value={note}
                maxLength={NOTE_MAX}
                placeholder={t("report.notePlaceholder")}
                onChange={event => setNote(event.target.value)}
              />
            )}
          </FormField>
          <FormField label={t("report.contact")}>
            {field => (
              <Input
                {...field}
                type="email"
                autoComplete="email"
                value={contact}
                maxLength={CONTACT_MAX}
                onChange={event => setContact(event.target.value)}
              />
            )}
          </FormField>
          {error ? (
            <p role="alert" className="share-form-error">
              {error}
            </p>
          ) : null}
        </form>
      </DialogBody>
    </Dialog>
  );
}

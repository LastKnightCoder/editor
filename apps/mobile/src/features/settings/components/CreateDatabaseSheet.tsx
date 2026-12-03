import { useEffect, useRef, useState, type FormEvent } from "react";
import { BottomSheet } from "../../../components/BottomSheet";
import { DatabaseNameInput, useDatabaseNameErrorText } from "../../../components/DatabaseNameInput";
import { validateDatabaseName } from "../../../services/database-name";
import { mapErrorToMessage, parseInvokeError } from "../../../services/errors";
import { useShellI18n } from "../../../app/shell.i18n";
import { useSettingsShellI18n } from "../shell.i18n";

export function CreateDatabaseSheet({
  open,
  existingNames,
  busy,
  onClose,
  onCreate,
}: {
  open: boolean;
  busy: boolean;
  existingNames: readonly string[];
  onClose: () => void;
  onCreate: (normalizedName: string) => Promise<void>;
}) {
  const { t } = useSettingsShellI18n();
  const { t: shellT } = useShellI18n();
  const formatError = useDatabaseNameErrorText();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setName("");
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [open]);

  const pending = useRef(false);
  const trimmed = name.trim();
  const validation = validateDatabaseName(name, existingNames);
  const inlineError =
    submitError ?? (!validation.ok && trimmed.length > 0 ? formatError(validation.error) : null);
  const canSubmit = validation.ok && !submitting && !busy;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!validation.ok || pending.current || busy) return;
    pending.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onCreate(validation.normalized);
      onClose();
    } catch (error) {
      const parsed = parseInvokeError(error);
      setSubmitError(
        mapErrorToMessage(parsed.code, parsed.message || shellT("database.createFailed"))
      );
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title={t("database.createTitle")}
      dismissible={!submitting}
      onClose={onClose}
    >
      <form onSubmit={event => void handleSubmit(event)} className="px-5 pt-1 pb-5">
        <p className="text-ink-2 mb-4 text-[13.5px] leading-relaxed">
          {t("database.createSubtitle")}
        </p>

        <DatabaseNameInput
          id="create-database-name"
          value={name}
          autoFocus
          disabled={submitting}
          error={inlineError}
          hint={t("database.createHint")}
          onChange={value => {
            setName(value);
            if (submitError) setSubmitError(null);
          }}
        />

        <button
          type="submit"
          disabled={!canSubmit}
          className="bg-accent text-ink-inverse active:bg-accent-hover mt-5 h-12 w-full rounded-[14px] text-[15px] font-semibold transition-opacity disabled:opacity-45"
        >
          {submitting ? t("database.creating") : t("database.createSubmit")}
        </button>
      </form>
    </BottomSheet>
  );
}

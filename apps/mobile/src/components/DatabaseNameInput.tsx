import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { useShellI18n } from "../app/shell.i18n";
import type { DatabaseNameValidationError } from "../services/database-name";

export function useDatabaseNameErrorText() {
  const { t } = useShellI18n();
  return (error: DatabaseNameValidationError): string => {
    switch (error) {
      case "empty":
        return t("database.name.error.empty");
      case "too_long":
        return t("database.name.error.tooLong");
      case "invalid_chars":
        return t("database.name.error.invalidChars");
      case "trailing_dot_or_space":
        return t("database.name.error.trailing");
      case "reserved":
        return t("database.name.error.reserved");
      case "duplicate":
        return t("database.name.error.duplicate");
    }
  };
}

export function DatabaseNameInput({
  id,
  value,
  onChange,
  onFocus,
  onBlur,
  autoFocus = false,
  disabled = false,
  error,
  hint,
  hintIcon,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  disabled?: boolean;
  error?: string | null;
  hint?: string;
  hintIcon?: ReactNode;
}) {
  const { t } = useShellI18n();
  const hasError = Boolean(error);

  return (
    <div>
      <label htmlFor={id} className="text-ink-2 mb-2 block text-[13px] font-semibold">
        {t("database.name.label")}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="done"
        placeholder={t("database.name.placeholder")}
        aria-invalid={hasError || undefined}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={event => onChange(event.target.value)}
        className={`bg-surface text-ink-1 placeholder:text-ink-3 h-12 w-full rounded-[14px] border-[1.5px] px-3.5 text-[16px] transition-[border-color,box-shadow] outline-none disabled:opacity-60 ${
          hasError
            ? "border-danger focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--tau-danger)_20%,transparent)]"
            : "border-line-1 focus:border-accent focus:shadow-[var(--tau-focus-ring)]"
        }`}
      />
      {hasError ? (
        <p
          role="alert"
          className="text-danger mt-2 flex items-start gap-1.5 text-[12.5px] leading-relaxed"
        >
          <Info size={14} strokeWidth={2} className="mt-[3px] shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p className="text-ink-3 mt-2 flex items-start gap-1.5 text-[12.5px] leading-relaxed">
          <span className="mt-[3px] shrink-0" aria-hidden="true">
            {hintIcon ?? <Info size={14} strokeWidth={1.9} />}
          </span>
          <span>{hint}</span>
        </p>
      ) : null}
    </div>
  );
}

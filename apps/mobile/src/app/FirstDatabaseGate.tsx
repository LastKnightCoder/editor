import { useRef, useState, type FormEvent } from "react";
import { Info, Smartphone } from "lucide-react";
import { DatabaseNameInput, useDatabaseNameErrorText } from "../components/DatabaseNameInput";
import { databaseDisplayName, validateDatabaseName } from "../services/database-name";
import { mapErrorToMessage, parseInvokeError } from "../services/errors";
import { useShellI18n } from "./shell.i18n";

export function FirstDatabaseGate({
  onCreate,
  recovered,
  onRecover,
}: {
  onCreate: (normalizedName: string) => Promise<void>;
  recovered: readonly { name: string }[];
  onRecover: (name: string) => Promise<void>;
}) {
  const { t } = useShellI18n();
  const formatError = useDatabaseNameErrorText();
  const [name, setName] = useState("");
  const [focused, setFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const trimmed = name.trim();
  const validation = validateDatabaseName(name);
  const inlineError =
    submitError ?? (!validation.ok && trimmed.length > 0 ? formatError(validation.error) : null);
  const canSubmit = validation.ok && !submitting;

  const pending = useRef(false);
  const submit = async (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await action();
    } catch (error) {
      const parsed = parseInvokeError(error);
      setSubmitError(mapErrorToMessage(parsed.code, parsed.message || t("database.createFailed")));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  };

  if (recovered.length) {
    return (
      <main className="mobile-kb-screen bg-page fixed inset-0 overflow-auto px-6 py-14">
        <section className="mx-auto max-w-[440px] space-y-4">
          <h1 className="text-ink-1 text-xl font-bold">{t("database.recover.title")}</h1>
          <p>{t("database.recover.hint")}</p>
          {recovered.map(({ name }) => (
            <button
              type="button"
              key={name}
              disabled={submitting}
              className="bg-surface text-ink-1 block w-full rounded-xl px-4 py-3 text-left"
              onClick={() => void submit(() => onRecover(name))}
            >
              {databaseDisplayName(name) || name}
            </button>
          ))}
          {submitError && <p role="alert">{submitError}</p>}
        </section>
      </main>
    );
  }
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (validation.ok) void submit(() => onCreate(validation.normalized));
  };

  return (
    <main className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
      <form
        onSubmit={event => void handleSubmit(event)}
        className="mx-auto flex h-full w-full max-w-[440px] flex-1 flex-col px-6 pt-[calc(24px+var(--mobile-safe-top))] pb-[calc(20px+var(--mobile-screen-safe-bottom))]"
      >
        {focused ? (
          <div className="flex items-center gap-3 pt-2">
            <BrandMark compact />
            <h1 className="text-ink-1 text-[21px] font-extrabold tracking-tight">
              {t("database.onboarding.title")}
            </h1>
          </div>
        ) : (
          <div className="pt-10">
            <BrandMark />
            <h1 className="text-ink-1 mt-5 text-[27px] leading-tight font-extrabold tracking-tight">
              {t("database.onboarding.title")}
            </h1>
            <p className="text-ink-2 mt-2.5 text-[14.5px] leading-relaxed">
              {t("database.onboarding.subtitle")}
            </p>
          </div>
        )}

        <div className={focused ? "mt-5" : "mt-7"}>
          <DatabaseNameInput
            id="first-database-name"
            value={name}
            disabled={submitting}
            error={inlineError}
            hint={focused ? t("database.onboarding.syncHint") : t("database.onboarding.localHint")}
            hintIcon={
              focused ? (
                <Info size={14} strokeWidth={1.9} />
              ) : (
                <Smartphone size={14} strokeWidth={1.9} />
              )
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChange={value => {
              setName(value);
              if (submitError) setSubmitError(null);
            }}
          />
        </div>

        <div className="mt-auto pt-4">
          <button
            type="submit"
            disabled={!canSubmit}
            className="bg-accent text-ink-inverse active:bg-accent-hover h-12 w-full rounded-[14px] text-[15.5px] font-semibold transition-opacity disabled:opacity-45"
          >
            {submitting ? t("database.onboarding.creating") : t("database.onboarding.submit")}
          </button>
        </div>
      </form>
    </main>
  );
}

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`text-ink-inverse shadow-lift grid shrink-0 place-items-center font-extrabold tracking-tight ${
        compact ? "h-10 w-10 rounded-[12px] text-[18px]" : "h-14 w-14 rounded-[16px] text-[26px]"
      }`}
      style={{
        background:
          "linear-gradient(145deg, var(--tau-accent), color-mix(in srgb, var(--tau-accent) 72%, #2c1e14))",
      }}
    >
      T
    </span>
  );
}

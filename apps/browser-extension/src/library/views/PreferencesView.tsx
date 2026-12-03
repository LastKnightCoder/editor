import { BellOff, Image, Keyboard, RotateCcw } from "lucide-react";
import { Button, cn } from "@tau/ui";
import { DEFAULT_READING_PREFS } from "../../shared/reading-prefs";
import { useLibraryI18n } from "../i18n";
import {
  useReadingPrefs,
  useSitePrefs,
  useUpdateReadingPrefs,
  useUpdateSitePref,
} from "../queries";
import { EmptyState, SiteMark } from "./parts";

function ToggleSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 flex-none items-center rounded-full transition-colors",
        checked ? "bg-accent" : "bg-line-1"
      )}
    >
      <span
        className={cn(
          "bg-surface size-4 rounded-full shadow-xs transition-transform",
          checked ? "translate-x-[18px]" : "translate-x-0.5"
        )}
      />
    </button>
  );
}

export function PreferencesView() {
  const { t } = useLibraryI18n();
  const prefsQuery = useReadingPrefs();
  const updatePrefs = useUpdateReadingPrefs();
  const sitePrefsQuery = useSitePrefs();
  const updateSite = useUpdateSitePref();

  const prefs = prefsQuery.data ?? DEFAULT_READING_PREFS;
  const sitePrefs = sitePrefsQuery.data ?? [];

  return (
    <main className="bg-surface min-h-0 flex-1 overflow-y-auto px-8 py-7">
      <div className="mx-auto max-w-[740px] space-y-7">
        <header className="space-y-1">
          <h1 className="text-tau-h2 text-ink-1 font-semibold">{t("prefs.title")}</h1>
          <p className="text-tau-meta text-ink-3">{t("prefs.subtitle")}</p>
        </header>

        <section className="space-y-3">
          <h2 className="text-tau-body text-ink-1 font-semibold">{t("prefs.readingSection")}</h2>
          <div className="border-line-1 bg-page/45 rounded-tau-md divide-line-1 divide-y border">
            <div className="flex items-start gap-3.5 px-4 py-3.5">
              <span className="bg-accent-soft text-accent-text rounded-tau-sm mt-0.5 grid size-8 flex-none place-items-center">
                <Keyboard size={16} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-tau-body text-ink-1 font-medium">
                  {t("prefs.shortcuts.title")}
                </div>
                <p className="text-tau-sm text-ink-3">{t("prefs.shortcuts.desc")}</p>
              </div>
              <ToggleSwitch
                checked={prefs.selectionShortcuts}
                label={t("prefs.shortcuts.title")}
                onChange={next => updatePrefs.mutate({ selectionShortcuts: next })}
              />
            </div>
            <div className="flex items-start gap-3.5 px-4 py-3.5">
              <span className="bg-accent-soft text-accent-text rounded-tau-sm mt-0.5 grid size-8 flex-none place-items-center">
                <Image size={16} strokeWidth={1.8} />
              </span>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="text-tau-body text-ink-1 font-medium">
                  {t("prefs.imagePill.title")}
                </div>
                <p className="text-tau-sm text-ink-3">{t("prefs.imagePill.desc")}</p>
              </div>
              <ToggleSwitch
                checked={prefs.imageHoverPill}
                label={t("prefs.imagePill.title")}
                onChange={next => updatePrefs.mutate({ imageHoverPill: next })}
              />
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-tau-body text-ink-1 font-semibold">{t("prefs.sitesSection")}</h2>
            <span className="text-tau-sm text-ink-3">{t("prefs.sitesHint")}</span>
          </div>
          {sitePrefs.length === 0 ? (
            <div className="border-line-1 bg-page/35 rounded-tau-md border py-10">
              <EmptyState icon={<BellOff size={20} strokeWidth={1.6} />}>
                {t("prefs.sitesEmpty")}
              </EmptyState>
            </div>
          ) : (
            <div className="border-line-1 bg-page/45 rounded-tau-md divide-line-1 divide-y border">
              {sitePrefs.map(entry => (
                <div key={entry.host} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <SiteMark host={entry.host} />
                  <span className="text-tau-body text-ink-1 min-w-[140px] flex-1 truncate font-medium">
                    {entry.host}
                  </span>
                  <label className="text-tau-sm text-ink-2 inline-flex items-center gap-2">
                    <span>{t("prefs.siteHideOrb")}</span>
                    <ToggleSwitch
                      checked={entry.hideOrb}
                      label={`${entry.host} ${t("prefs.siteHideOrb")}`}
                      onChange={next =>
                        updateSite.mutate({ host: entry.host, patch: { hideOrb: next } })
                      }
                    />
                  </label>
                  <label className="text-tau-sm text-ink-2 inline-flex items-center gap-2">
                    <span>{t("prefs.siteMuteSelection")}</span>
                    <ToggleSwitch
                      checked={entry.muteSelection}
                      label={`${entry.host} ${t("prefs.siteMuteSelection")}`}
                      onChange={next =>
                        updateSite.mutate({ host: entry.host, patch: { muteSelection: next } })
                      }
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={RotateCcw}
                    onClick={() =>
                      updateSite.mutate({
                        host: entry.host,
                        patch: { hideOrb: false, muteSelection: false },
                      })
                    }
                  >
                    {t("prefs.siteRestore")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

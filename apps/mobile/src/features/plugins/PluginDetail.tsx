import { pluginTranslator, usePluginI18n, pluginPermission, pluginError } from "./i18n";
import { pluginControlsTranslator, usePluginControlsI18n } from "./controls.i18n";
import { PluginOperations } from "./PluginOperations";
import {
  createSettingsDraftController,
  SettingsDraftProvider,
  type SettingsDraftController,
} from "@tau/plugins/settings-draft";
import { PluginPageComponentScope } from "../../app/plugins/component-page-scope";
import { MOBILE_AI_ENABLED, filterVisiblePermissions } from "../../config/aiFeature";
import { PluginPermissionControls } from "./PluginPermissionControls";
import { MobileProviderSettings } from "./ProviderSettings";
import { useEffect, useId, useState, type ReactNode } from "react";
import {
  ChevronRight,
  ExternalLink,
  Github,
  Layers,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { comparePluginVersions } from "@tau/plugins/package";
import {
  describeCenterPermissions,
  formatPluginLocales,
  formatSize,
  pluginPortalUrl,
  resolvePluginMetadata,
  resolvePluginReadme,
  type CenterRelease,
} from "@tau/plugins/center";
import { Button, ErrorBoundary, Loading, Switch, cn } from "@tau/ui";
import { useNavigator, usePage } from "../../router";
import { PageHeaderButton } from "../../components/PageHeader";
import { useMobilePlugins, useMobilePluginStatus } from "../../app/plugins/context";
import type { MobilePluginRuntime } from "../../app/plugins/runtime";
import { PluginPageShell } from "./PluginPageView";
import { CenterInstallSheet } from "./CenterInstallSheet";
import { CompatibilityNote } from "./components/CompatibilityNote";
import { DetailTabs } from "./components/DetailTabs";
import { PluginChangesBanner } from "./components/PluginChangesBanner";
import { PluginIcon } from "./components/PluginIcon";
import { PluginManageSheet } from "./components/PluginManageSheet";
import { PluginSettingsCard } from "./components/PluginSettingsCard";
import {
  SettingsDraftBar,
  SettingsLeaveSheet,
  useSettingsDraftSnapshot,
} from "./components/SettingsDraftBar";
import { PluginMarkdown } from "./components/PluginMarkdown";
import { ReleaseHistoryList } from "./components/ReleaseHistoryList";
import { StoreActionButton } from "./components/StoreActionButton";
import { TargetSummary } from "./components/TargetSummary";
import { PLATFORM_LABELS, categoryLabel } from "./components/centerDisplay";
import {
  STATUS_DISPLAY,
  hasPendingChange,
  lifecycleOf,
  type StatusTone,
} from "./components/pluginStatus";
import { storePrimaryAction, storeActionReason, storeTaskPhase } from "./components/storeActions";
import {
  useMobileCenterConfig,
  useMobileCenterInstall,
  useMobileCenterRelease,
  useMobileCenterResolution,
  useMobileCenterVersions,
} from "./data/center-queries";
import { usePluginManager, type ManagedPluginItem } from "./data/usePluginManager";

const t = pluginTranslator.t;
const tc = pluginControlsTranslator.t;

type DetailTab = "intro" | "settings" | "permissions" | "versions";

const STATUS_DOT: Record<StatusTone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-ink-3",
};

const swallow = (action: Promise<unknown>) => void action.catch(() => undefined);
const open = (url: string) => swallow(openUrl(url));

/**
 * 插件详情：商店资料与已安装管理合一。顶部直出身份、定位与主操作，
 * 下方吸顶分段标签与连续纸面承载介绍、设置、权限与版本。
 * 未连上插件中心时（开发安装、离线）只展示本机已安装信息。
 */
export function PluginDetail() {
  const { locale } = usePluginI18n();
  const { params } = usePage<{ pluginId: string }>();
  const pluginId = params.pluginId;
  const config = useMobileCenterConfig();
  const host = config.data?.host ?? null;
  const versions = useMobileCenterVersions(pluginId, "all");
  const { query: resolution } = useMobileCenterResolution(pluginId);
  const manager = usePluginManager();
  const install = useMobileCenterInstall();
  const runtime = useMobilePlugins();
  const idPrefix = useId();
  const [tab, setActiveTab] = useState<DetailTab>("intro");
  const [scrolledPastHero, setScrolledPastHero] = useState(false);
  // 设置分区的草稿跟随详情页实例：切 tab、切分组、返回都先问
  const [draft] = useState(() => createSettingsDraftController());
  const draftSnapshot = useSettingsDraftSnapshot(draft);
  useEffect(() => () => draft.dispose(), [draft]);
  const setTab = (next: DetailTab) =>
    void draft.confirmLeave().then(leave => leave && setActiveTab(next));
  const [installing, setInstalling] = useState(false);
  const [managing, setManaging] = useState(false);

  const history = [
    ...new Map(
      versions.data?.pages.flatMap(page => page.items).map(item => [item.releaseId, item])
    ).values(),
  ].sort((a, b) => comparePluginVersions(b.version, a.version));
  const latest = (host && history.find(item => item.targets[host.platform])) ?? history[0] ?? null;
  const release = useMobileCenterRelease(latest?.releaseId ?? null);
  const installed = manager.items.find(item => item.id === pluginId) ?? null;
  const compatible = resolution.data?.release ?? null;
  const installationEnabled = !!config.data?.installationEnabled;
  const center = release.data ?? null;

  const failure = config.error ?? versions.error ?? release.error;
  if (
    !installed &&
    (manager.loading || config.isPending || versions.isPending || (latest && release.isPending))
  )
    return (
      <PluginPageShell>
        <Loading minHeight={240} label={t("center.loading")} />
      </PluginPageShell>
    );
  if (!installed && (failure || !latest || !center))
    return (
      <PluginPageShell title={t("detail.title")}>
        <div role="alert" className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <p className="text-ink-1 text-[15px] font-semibold">
            {failure ? t("detail.failed") : t("detail.notFound")}
          </p>
          <p className="text-ink-2 text-[13px] break-words">
            {failure ? String(failure) : t("detail.notFoundHint")}
          </p>
          {failure && (
            <Button
              className="min-h-11"
              onClick={() => void (config.isError ? config.refetch() : versions.refetch())}
            >
              {t("common.retry")}
            </Button>
          )}
        </div>
      </PluginPageShell>
    );

  const manifest = center?.content.manifest;
  const resolvedMeta = resolvePluginMetadata(
    {
      name: manifest?.name ?? installed?.name ?? pluginId,
      description: manifest?.description,
      i18n: manifest?.i18n ?? installed?.i18n,
    },
    locale
  );
  const name = resolvedMeta.name;
  const description = resolvedMeta.description ?? "";
  const primary = storePrimaryAction({
    compatibleVersion: compatible?.version ?? null,
    installed,
    installationEnabled,
  });
  const task = install.task(pluginId);
  const phase = storeTaskPhase(task);
  const permissions = filterVisiblePermissions(
    installed?.permissions ??
      (manifest && "permissions" in manifest ? (manifest.permissions ?? []) : [])
  );
  const status = installed ? lifecycleOf(installed, phase, task?.error) : null;
  const hasStoreAction = !installed || primary.kind !== "installed" || !!phase;
  const hasUpdate = primary.kind === "update";
  const hasPendingPermissions = Boolean(
    installed && runtime?.permissions && runtime.permissions.pendingFor(pluginId).length > 0
  );
  const fullyCompatible = Boolean(
    resolution.data && latest && compatible && compatible.version === latest.version
  );

  const tabs: { key: DetailTab; label: string; dot?: boolean }[] = [
    { key: "intro", label: t("detail.intro") },
    ...(installed
      ? [{ key: "settings" as const, label: t("common.settings"), dot: draftSnapshot.dirty }]
      : []),
    { key: "permissions", label: t("detail.permissions"), dot: hasPendingPermissions },
    { key: "versions", label: t("detail.versions"), dot: hasUpdate },
  ];
  const activeTab = tabs.some(item => item.key === tab) ? tab : "intro";
  const contributions =
    installed?.active && runtime?.contributions ? runtime.contributions(pluginId) : null;
  const mcpSourceId = runtime?.aiMcp?.getSnapshot().find(state => state.pluginId === pluginId)?.id;

  return (
    <PluginPageShell
      bleed
      title={scrolledPastHero ? name : undefined}
      onScroll={event => {
        const past = event.currentTarget.scrollTop > 56;
        if (past !== scrolledPastHero) setScrolledPastHero(past);
      }}
      actions={
        <>
          <PageHeaderButton
            icon={<ExternalLink size={19} strokeWidth={2.2} />}
            aria-label={t("detail.openPortal")}
            onClick={() => open(pluginPortalUrl(pluginId))}
          />
          {installed && manager.managementEnabled && (
            <PageHeaderButton
              icon={<MoreHorizontal size={22} strokeWidth={2.4} />}
              aria-label={t("detail.manage")}
              onClick={() => setManaging(true)}
            />
          )}
        </>
      }
    >
      {/* 头部决策区：身份、简介、单一操作行与异常提示，直接落在 bg-page 上 */}
      <div className="flex shrink-0 flex-col gap-3.5 px-5 pt-2 pb-4">
        <Hero
          pluginId={pluginId}
          name={name}
          description={description}
          publisher={center?.publisher.login ?? null}
          version={installed?.version ?? latest?.version ?? null}
          size={center ? formatSize(center.size) : null}
          category={manifest?.categories?.[0] ?? null}
        />

        <div className="flex items-center gap-2.5">
          {hasStoreAction && (
            <StoreActionButton
              size="lg"
              primary={primary}
              phase={phase}
              onPress={() => setInstalling(true)}
              onCancel={() => swallow(install.cancel(pluginId))}
              onRetry={() => swallow(install.retry(pluginId))}
            />
          )}
          {installed && status && (
            <StatusControl
              item={installed}
              status={status}
              manager={manager}
              compact={hasStoreAction}
            />
          )}
        </div>

        {storeActionReason(primary) && (
          <p className="text-ink-3 text-[12px]">{storeActionReason(primary)}</p>
        )}
        {installed && hasPendingChange(installed) && <PluginChangesBanner changes={[name]} />}
        {installed?.error && (
          <p
            role="alert"
            className="bg-danger-soft text-danger rounded-[12px] px-3.5 py-2.5 text-[12.5px] leading-relaxed break-words"
          >
            {installed.errorCode ? t(installed.errorCode) : installed.error}
          </p>
        )}
        {host && resolution.isPending ? (
          <p className="text-ink-3 text-[12px]">{t("detail.checking")}</p>
        ) : resolution.data && latest ? (
          <CompatibilityNote
            latestVersion={latest.version}
            compatibleVersion={compatible?.version ?? null}
            compatibility={resolution.data.compatibility}
          />
        ) : resolution.isError ? (
          <p role="alert" className="text-danger text-[12px]">
            {t("detail.checkFailed", { error: pluginError(resolution.error) })}
          </p>
        ) : !host && config.data ? (
          <p className="text-ink-3 text-[12px]">{t("detail.mobileUnsupported")}</p>
        ) : null}
      </div>

      <DetailTabs idPrefix={idPrefix} items={tabs} value={activeTab} onChange={setTab} />

      {/* 连续纸面正文区：统一 bg-surface 铺满底部，以细分隔线和留白分层 */}
      <div
        role="tabpanel"
        id={`${idPrefix}-panel-${activeTab}`}
        aria-labelledby={`${idPrefix}-tab-${activeTab}`}
        className="bg-surface flex flex-1 flex-col gap-5 px-5 pt-4 pb-[calc(2.5rem+var(--mobile-screen-safe-bottom))]"
      >
        {activeTab === "intro" && (
          <IntroTab
            pluginId={pluginId}
            release={center}
            host={host?.platform ?? null}
            fullyCompatible={fullyCompatible}
            installedLocales={installed?.locales}
            loading={!!latest && release.isPending}
            editor={!!installed?.editor}
            installed={!!installed}
            contributions={contributions}
            mcpSourceId={mcpSourceId}
          />
        )}
        {activeTab === "settings" && installed && (
          <SettingsTab runtime={runtime} item={installed} manager={manager} draft={draft} />
        )}
        {activeTab === "permissions" && (
          <PermissionsTab
            pluginId={pluginId}
            pluginName={installed?.name ?? name}
            permissions={permissions}
            installed={!!installed}
            runtime={runtime}
          />
        )}
        {activeTab === "versions" && (
          <VersionsTab
            history={history}
            host={host}
            latest={latest}
            center={center}
            compatible={compatible}
            installed={installed}
            versions={versions}
          />
        )}
      </div>

      {installing && (
        <CenterInstallSheet
          pluginId={pluginId}
          name={name}
          installedVersion={installed?.version ?? null}
          installedPermissions={installed?.permissions}
          onClose={() => setInstalling(false)}
        />
      )}
      {installed && (
        <PluginManageSheet
          open={managing}
          item={installed}
          onClose={() => setManaging(false)}
          onAction={(kind, purgeData) => swallow(manager.actions.run(kind, pluginId, purgeData))}
        />
      )}
    </PluginPageShell>
  );
}

function Hero({
  pluginId,
  name,
  description,
  publisher,
  version,
  size,
  category,
}: {
  pluginId: string;
  name: string;
  description: string;
  publisher: string | null;
  version: string | null;
  size: string | null;
  category: Parameters<typeof categoryLabel>[0] | null;
}) {
  usePluginI18n();
  const meta = [publisher && `@${publisher}`, category && categoryLabel(category), size].filter(
    Boolean
  );
  return (
    <header className="flex items-start gap-3.5">
      <PluginIcon id={pluginId} name={name} size="lg" />
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h1 className="text-ink-1 text-[20px] leading-tight font-extrabold tracking-tight">
            {name}
          </h1>
          {version && (
            <span className="text-ink-3 font-mono text-[12px] font-medium">v{version}</span>
          )}
        </div>
        {description && (
          <p className="text-ink-2 mt-1 line-clamp-2 text-[13px] leading-[1.45]">{description}</p>
        )}
        {meta.length > 0 && (
          <p className="text-ink-3 mt-1.5 truncate text-[12px]">{meta.join(" · ")}</p>
        )}
      </div>
    </header>
  );
}

function StatusControl({
  item,
  status,
  manager,
  compact,
}: {
  item: ManagedPluginItem;
  status: ReturnType<typeof lifecycleOf>;
  manager: ReturnType<typeof usePluginManager>;
  compact: boolean;
}) {
  const { locale } = usePluginI18n();
  const display = STATUS_DISPLAY[status.kind];
  const kind = item.enabled ? "disable" : "enable";
  const indicator = (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[display.tone])} />
      <span
        className={cn(
          "truncate font-semibold",
          compact ? "text-ink-2 text-[12.5px]" : "text-ink-1 text-[13.5px]"
        )}
      >
        {display.label}
      </span>
    </span>
  );

  if (!manager.managementEnabled) {
    return (
      <div
        className={cn(
          "bg-surface border-line-1 flex h-11 items-center rounded-[13px] border px-3.5",
          compact ? "shrink-0" : "min-w-0 flex-1"
        )}
      >
        {indicator}
      </div>
    );
  }

  return (
    <label
      className={cn(
        "bg-surface border-line-1 flex h-11 items-center justify-between gap-2.5 rounded-[13px] border",
        compact ? "shrink-0 px-3" : "min-w-0 flex-1 px-3.5"
      )}
    >
      {indicator}
      <Switch
        aria-label={t(item.enabled ? "manage.disableName" : "manage.enableName", {
          name: resolvePluginMetadata(item, locale).name,
        })}
        checked={item.enabled}
        disabled={!item.actions[kind].allowed}
        onCheckedChange={() => swallow(manager.actions.run(kind, item.id))}
      />
    </label>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  usePluginI18n();
  return (
    <div className="border-line-2 flex items-center justify-between gap-4 py-2.5 text-[13px] [&+&]:border-t">
      <dt className="text-ink-3 shrink-0">{label}</dt>
      <dd className="text-ink-1 flex min-w-0 items-center justify-end gap-1 truncate text-right">
        {children}
      </dd>
    </div>
  );
}

const CONTRIBUTION_LABELS = {
  get elements() {
    return t("detail.contentBlocks");
  },
  get pages() {
    return t("category.page");
  },
  get entries() {
    return t("contribution.navigation");
  },
  get settings() {
    return t("detail.settingsPage");
  },
  get homePanels() {
    return t("detail.todayCards");
  },
  skills: "Skill",
  mcp: "MCP",
} as const;

function IntroTab({
  pluginId,
  release,
  host,
  fullyCompatible,
  installedLocales,
  loading,
  editor,
  installed,
  contributions,
  mcpSourceId,
}: {
  pluginId: string;
  release: CenterRelease | null;
  host: keyof CenterRelease["targets"] | null;
  fullyCompatible: boolean;
  installedLocales?: readonly string[];
  loading: boolean;
  editor: boolean;
  installed: boolean;
  contributions: Record<keyof typeof CONTRIBUTION_LABELS, number> | null;
  mcpSourceId?: string;
}) {
  const { locale } = usePluginI18n();
  const navigator = useNavigator();
  const manifest = release?.content.manifest;
  const readme = release ? resolvePluginReadme(release.content, locale) : "";
  const declaredLocales = manifest?.locales ?? installedLocales;
  const minApp = host ? release?.targets[host]?.minAppVersion : undefined;
  const published = release
    ? new Intl.DateTimeFormat(locale, {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(new Date(release.publishedAt))
    : null;

  const openers: Partial<Record<keyof typeof CONTRIBUTION_LABELS, () => void>> = MOBILE_AI_ENABLED
    ? {
        skills: () => navigator.push("aiSkills", { sourceId: pluginId }),
        ...(mcpSourceId
          ? { mcp: () => navigator.push("aiMcpDetail", { sourceId: mcpSourceId }) }
          : {}),
      }
    : {};
  const provided = contributions
    ? (Object.keys(CONTRIBUTION_LABELS) as (keyof typeof CONTRIBUTION_LABELS)[]).filter(
        key => (MOBILE_AI_ENABLED || (key !== "skills" && key !== "mcp")) && contributions[key] > 0
      )
    : [];

  return (
    <>
      {installed && (
        <section className="flex flex-col gap-2">
          <h2 className="text-ink-1 text-[13px] font-bold">{t("detail.provides")}</h2>
          {provided.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {provided.map(key => {
                const openTarget = openers[key];
                const label = (
                  <>
                    {CONTRIBUTION_LABELS[key]}
                    <span className="text-ink-3 text-[12px] tabular-nums">
                      {contributions?.[key]}
                    </span>
                    {openTarget && <ChevronRight size={13} className="text-ink-3" aria-hidden />}
                  </>
                );
                const className =
                  "bg-page text-ink-1 inline-flex h-8 items-center gap-1.5 rounded-[10px] px-3 text-[12.5px] font-medium";
                return (
                  <li key={key}>
                    {openTarget ? (
                      <button type="button" className={className} onClick={openTarget}>
                        {label}
                      </button>
                    ) : (
                      <span className={className}>{label}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-ink-3 flex items-center gap-1.5 text-[12.5px]">
              <Layers size={14} aria-hidden />
              {contributions ? t("detail.noContributions") : t("detail.enabledVisible")}
            </p>
          )}
        </section>
      )}

      <section className={cn("flex flex-col gap-2.5", installed && "border-line-2 border-t pt-4")}>
        <h2 className="text-ink-1 text-[13px] font-bold">{t("detail.readme")}</h2>
        {readme ? (
          <PluginMarkdown source={readme} />
        ) : (
          <p className="text-ink-3 text-[13px]">
            {loading
              ? t("detail.reading")
              : release
                ? t("detail.noReadme")
                : t("detail.offlineReadme")}
          </p>
        )}
        {editor && (
          <p className="text-ink-3 text-[12px] leading-relaxed">{t("detail.searchHint")}</p>
        )}
      </section>

      <section className="border-line-2 flex flex-col gap-1 border-t pt-4">
        <h2 className="text-ink-1 pb-1 text-[13px] font-bold">{t("detail.info")}</h2>
        <dl>
          {published && <InfoRow label={t("detail.published")}>{published}</InfoRow>}
          {release && <InfoRow label={t("detail.size")}>{formatSize(release.size)}</InfoRow>}
          {minApp && (
            <InfoRow label={t("detail.requireTau")}>
              <span className="truncate">
                {fullyCompatible
                  ? `Tau ≥ ${minApp} · ${t("compatibility.full")}`
                  : `Tau ≥ ${minApp}`}
              </span>
            </InfoRow>
          )}
          {manifest?.categories?.length ? (
            <InfoRow label={t("category.label")}>
              {manifest.categories.map(categoryLabel).join("、")}
            </InfoRow>
          ) : null}
          {declaredLocales?.length ? (
            <InfoRow label={t("detail.languages")}>
              {formatPluginLocales(declaredLocales, locale).join(
                locale.startsWith("zh") ? "、" : ", "
              )}
            </InfoRow>
          ) : null}
          <InfoRow label={t("detail.pluginId")}>
            <span className="truncate font-mono text-[12px]">{pluginId}</span>
          </InfoRow>
          {release?.repository && (
            <InfoRow label={t("detail.source")}>
              <button
                type="button"
                className="text-accent-text flex min-w-0 items-center gap-1 font-medium"
                onClick={() => open(release.repository)}
              >
                <Github size={13} className="shrink-0" aria-hidden />
                <span className="truncate">
                  {release.repository.replace(/^https:\/\/github\.com\//, "")}
                </span>
              </button>
            </InfoRow>
          )}
          {release && (
            <InfoRow label="SHA-256">
              <span className="font-mono text-[12px]">{release.sha256.slice(0, 12)}…</span>
            </InfoRow>
          )}
        </dl>
      </section>
    </>
  );
}

function SettingsTab({
  runtime,
  item,
  manager,
  draft,
}: {
  runtime: MobilePluginRuntime | null;
  item: ManagedPluginItem;
  manager: ReturnType<typeof usePluginManager>;
  draft: SettingsDraftController;
}) {
  usePluginI18n();
  const navigator = useNavigator();
  const { phase } = useMobilePluginStatus();
  const sections = [...(runtime?.settings.entries() ?? [])].filter(
    ([, entry]) => entry.context.pluginId === item.id && runtime?.active(entry.context)
  );
  const [selected, setSelected] = useState<string | null>(null);
  if (!item.active)
    return phase === "starting" ? (
      <Loading minHeight={160} label={t("center.pluginLoading")} />
    ) : (
      <div className="flex flex-col items-center gap-3 py-8 text-center">
        <p className="text-ink-2 text-[13px] leading-relaxed">{t("detail.settingsUnavailable")}</p>
        {manager.managementEnabled && !item.enabled && item.actions.enable.allowed && (
          <Button
            size="sm"
            variant="soft"
            onClick={() => swallow(manager.actions.run("enable", item.id))}
          >
            {t("common.enable")}
          </Button>
        )}
      </div>
    );
  if (!sections.length)
    return <p className="text-ink-3 py-8 text-center text-[13px]">{t("detail.noSettings")}</p>;
  const [id, active] = sections.find(([key]) => key === selected) ?? sections[0];
  const Component = active.definition.component;
  return (
    <>
      {sections.length > 1 && (
        <nav aria-label={t("detail.settingsGroups")} className="flex flex-wrap gap-2">
          {sections.map(([key, entry]) => (
            <Button
              key={key}
              size="sm"
              variant={key === id ? "soft" : "ghost"}
              aria-current={key === id ? "page" : undefined}
              onClick={() => void draft.confirmLeave().then(leave => leave && setSelected(key))}
            >
              {entry.definition.title}
            </Button>
          ))}
        </nav>
      )}
      <section aria-label={active.definition.title} className="min-w-0">
        {active.definition.target === "tts" ||
        active.definition.target === "asr" ||
        active.definition.target === "images" ? (
          <MobileProviderSettings key={id} entry={active} />
        ) : active.definition.target === "sync" || active.definition.target === "upload" ? (
          <Button
            onClick={() =>
              navigator.push(
                active.definition.target === "sync" ? "syncProvider" : "uploadProvider",
                {
                  providerId: active.context.pluginId,
                }
              )
            }
          >
            {active.definition.target === "sync"
              ? t("detail.syncConfig")
              : t("detail.uploadConfig")}
          </Button>
        ) : Component ? (
          <SettingsDraftProvider controller={draft}>
            <ErrorBoundary key={id}>
              <PluginSettingsCard plain>
                <PluginPageComponentScope context={active.context} guard={draft.confirmLeave}>
                  <Component context={active.context} />
                </PluginPageComponentScope>
              </PluginSettingsCard>
            </ErrorBoundary>
            <SettingsDraftBar controller={draft} />
            <SettingsLeaveSheet controller={draft} />
          </SettingsDraftProvider>
        ) : null}
      </section>
    </>
  );
}

function PermissionsTab({
  pluginId,
  pluginName,
  permissions,
  installed,
  runtime,
}: {
  pluginId: string;
  pluginName: string;
  permissions: readonly string[];
  installed: boolean;
  runtime: MobilePluginRuntime | null;
}) {
  usePluginI18n();
  usePluginControlsI18n();
  const described = describeCenterPermissions([...permissions]);
  const liveControls = Boolean(installed && runtime?.permissions);

  return (
    <>
      {liveControls && runtime?.permissions ? (
        <PluginPermissionControls
          broker={runtime.permissions}
          database={runtime.workspaceId}
          pluginId={pluginId}
          pluginName={pluginName}
          permissions={permissions}
        />
      ) : (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-ink-1 text-[13px] font-bold">{t("detail.permissionsDeclared")}</h2>
            {described.length > 0 && (
              <span className="text-ink-3 text-[12px] tabular-nums">{described.length}</span>
            )}
          </div>
          {described.length === 0 ? (
            <div className="bg-ok-soft flex items-start gap-3 rounded-[14px] p-3.5">
              <ShieldCheck size={18} className="text-ok mt-0.5 shrink-0" aria-hidden />
              <div className="min-w-0 space-y-0.5">
                <div className="text-ink-1 text-[13.5px] font-bold">
                  {t("install.noPermissions")}
                </div>
                <p className="text-ink-2 text-[12.5px] leading-relaxed">
                  {t("detail.noPermissionsHint")}
                </p>
              </div>
            </div>
          ) : (
            <ul className="divide-line-2 flex flex-col divide-y">
              {described.map(item => (
                <li
                  key={item.permission}
                  className="flex items-center justify-between gap-3 py-3 first:pt-1"
                >
                  <span className="text-ink-1 text-[13.5px] font-medium">
                    {pluginPermission(item.permission)}
                  </span>
                  <span className="bg-hover text-ink-3 shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-semibold">
                    {tc("permission.ask")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {installed && runtime?.data && (
        <PluginOperations data={runtime.data} pluginId={pluginId} database={runtime.workspaceId} />
      )}

      <footer className="border-line-2 text-ink-3 flex items-start gap-2 border-t pt-4 text-[12px] leading-relaxed">
        <ShieldAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
        <span>{t("detail.riskMobile")}</span>
      </footer>
    </>
  );
}

function VersionsTab({
  history,
  host,
  latest,
  center,
  compatible,
  installed,
  versions,
}: {
  history: readonly CenterRelease[];
  host: NonNullable<ReturnType<typeof useMobileCenterConfig>["data"]>["host"];
  latest: CenterRelease | null;
  center: CenterRelease | null;
  compatible: CenterRelease | null;
  installed: ManagedPluginItem | null;
  versions: ReturnType<typeof useMobileCenterVersions>;
}) {
  usePluginI18n();
  return (
    <>
      {center?.content.changelog && (
        <section className="flex flex-col gap-2.5">
          <h2 className="text-ink-1 text-[13px] font-bold">{t("detail.changelog")}</h2>
          <PluginMarkdown source={center.content.changelog} />
        </section>
      )}

      <section
        className={cn(
          "flex flex-col gap-3",
          center?.content.changelog && "border-line-2 border-t pt-4"
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-ink-1 text-[13px] font-bold">{t("version.history")}</h2>
          {history.length > 0 && (
            <span className="text-ink-3 text-[12px] tabular-nums">{history.length}</span>
          )}
        </div>
        {history.length > 0 ? (
          <ReleaseHistoryList
            platformLabel={host ? PLATFORM_LABELS[host.platform] : t("detail.thisPlatform")}
            items={history.map((item, index) => {
              const minAppVersion = host && item.targets[host.platform]?.minAppVersion;
              return {
                releaseId: item.releaseId,
                version: item.version,
                publishedAt: item.publishedAt,
                declared: !host || !!item.targets[host.platform],
                requiredAppVersion:
                  host && minAppVersion && comparePluginVersions(host.appVersion, minAppVersion) < 0
                    ? minAppVersion
                    : undefined,
                latest: index === 0,
                compatible: item.releaseId === compatible?.releaseId,
                installed: item.version === installed?.version,
              };
            })}
          />
        ) : (
          <p className="text-ink-3 text-[13px]">
            {versions.isPending ? t("detail.loadingVersions") : t("detail.versionsUnavailable")}
          </p>
        )}
        {versions.hasNextPage && (
          <Button
            className="min-h-11 self-center"
            loading={versions.isFetchingNextPage}
            onClick={() => void versions.fetchNextPage()}
          >
            {t("detail.moreVersions")}
          </Button>
        )}
      </section>

      {latest && (
        <section className="border-line-2 flex flex-col gap-2.5 border-t pt-4">
          <h2 className="text-ink-1 text-[13px] font-bold">{t("detail.compatibilityDetails")}</h2>
          <TargetSummary
            targets={latest.targets}
            platform={host?.platform ?? null}
            appVersion={host?.appVersion ?? null}
          />
          <p className="text-ink-3 text-[12px] leading-relaxed">{t("detail.versionHint")}</p>
        </section>
      )}
    </>
  );
}

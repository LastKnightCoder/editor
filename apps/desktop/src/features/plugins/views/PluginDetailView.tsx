import { versionNote, installedPluginError } from "../display";
import {
  CONTRIBUTION_HINTS,
  CONTRIBUTION_LABELS,
  STATE_LABELS,
  STATIC_PACKAGE_LABELS,
} from "../display";
import { pluginTranslator, usePluginI18n } from "@/features/plugins/i18n";
import { SETTINGS_SECTIONS } from "@/features/settings/sections";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, Github, Layers, ShieldAlert } from "lucide-react";
import { Button, FadeScroll, Switch, Tabs } from "@tau/ui";
import { usePage, usePageParams } from "@/page/PageProvider";
import { useDesktopPluginError, useDesktopPlugins } from "@/app/plugins/context";
import {
  PLUGIN_DETAIL_KEY,
  type DesktopPluginRuntime,
  type PluginSettingsKey,
} from "@/app/plugins/runtime";
import { openExternal } from "@/commands/extra";
import { useSettingsStore } from "@/app/settingsStore";
import type { PluginCatalogEntry, PluginRelease } from "@/types/plugin-center";
import {
  formatPluginLocales,
  formatSize,
  pluginPortalUrl,
  resolvePluginMetadata,
  resolvePluginReadme,
} from "@tau/plugins/center";
import {
  createSettingsDraftController,
  SettingsDraftProvider,
  type SettingsDraftController,
} from "@tau/plugins/settings-draft";
import {
  installState,
  installedPlugins,
  pendingCount,
  versionRows,
  type InstalledPlugin,
  type VersionRowModel,
} from "../model";
import { usePluginCatalog, usePluginRelease, usePluginVersions } from "../queries";
import { usePluginControl } from "../usePluginControl";
import { PluginIcon } from "../components/PluginIcon";
import { CategoryTag } from "../components/CategoryTag";
import { PluginMarkdown } from "../components/PluginMarkdown";
import {
  InstallButton,
  RestartBar,
  SourceChip,
  StagedChip,
  UninstallDialog,
} from "../components/PluginParts";
import { PluginSettingsView } from "./PluginSettingsView";
import { PluginAISettings } from "../components/PluginAISettings";
import { PluginMenu } from "./PluginsView";
import { PluginCommunityTab } from "../components/PluginCommunityTab";
import { PluginPermissionsTab } from "../permissions/PluginPermissionsTab";
import { PluginBackendPanel } from "../components/PluginBackendPanel";
import {
  SettingsDraftBar,
  SettingsLeaveDialog,
  useSettingsDraftGuards,
  useSettingsDraftSnapshot,
} from "../components/SettingsDraftBar";
const t = pluginTranslator.t;

type DetailTab =
  | "readme"
  | "settings"
  | "permissions"
  | "backend"
  | "changelog"
  | "versions"
  | "community";
export type PluginDetailParams = {
  pluginId: string;
  tab?: string;
  section?: string;
  /** 从哪个设置分区跳来：设置页显示返回条 */
  from?: string;
};

export function PluginDetailView() {
  const { locale } = usePluginI18n();
  const runtime = useDesktopPlugins();
  const startupError = useDesktopPluginError();
  const { navigator } = usePage();
  const params = usePageParams<PluginDetailParams>();
  const catalog = usePluginCatalog();
  const entry = catalog.data?.items.find(item => item.pluginId === params.pluginId);
  const installed = runtime
    ? installedPlugins(runtime).find(item => item.info.id === params.pluginId)
    : undefined;
  const release = usePluginRelease(installed?.releaseId ?? entry?.latest.releaseId);
  // 设置分区的草稿跟随详情页实例：切 tab、切分组、离开页面都先问
  const [draft] = useState(() => createSettingsDraftController());
  useEffect(() => () => draft.dispose(), [draft]);
  useSettingsDraftGuards(draft);
  const settingsDirty = useSettingsDraftSnapshot(draft).dirty;

  if (!runtime)
    return (
      <Paper>
        <p role={startupError ? "alert" : undefined} className="text-tau-body text-ink-2">
          {startupError || t("center.preparing")}
        </p>
      </Paper>
    );
  if (!installed && !entry)
    return (
      <Paper>
        <p className="text-tau-body text-ink-2 mb-3">
          {catalog.loading ? t("detail.loading") : t("detail.unavailable")}
        </p>
        {!catalog.loading && (
          <Button onClick={() => navigator.push("plugins", { tab: "installed" })}>
            {t("detail.back")}
          </Button>
        )}
      </Paper>
    );

  // 换 tab 或分组也是页面导航，由离开守卫拦下未保存的修改
  const setTab = (tab: DetailTab, section?: string) =>
    navigator.push(PLUGIN_DETAIL_KEY, {
      pluginId: params.pluginId,
      tab,
      section,
      ...(tab === "settings" && params.from ? { from: params.from } : {}),
    });
  const changelog = release.data?.content.changelog;
  const tabs: { key: DetailTab; label: ReactNode; children: ReactNode }[] = [
    {
      key: "readme",
      label: t("detail.intro"),
      children: release.data ? (
        <PluginMarkdown source={resolvePluginReadme(release.data.content, locale)} />
      ) : (
        <p className="text-tau-body text-ink-2">
          {release.isPending && (installed?.releaseId || entry)
            ? t("detail.reading")
            : release.error
              ? t("detail.readFailed")
              : t("detail.noReadme")}
        </p>
      ),
    },
  ];
  if (installed)
    tabs.push({
      key: "settings",
      label: settingsDirty ? (
        <span className="inline-flex items-center gap-1.5">
          {t("common.settings")}
          <span aria-label={t("detail.dirty")} className="bg-accent size-1.5 rounded-full" />
        </span>
      ) : (
        t("common.settings")
      ),
      children: (
        <SettingsTab
          runtime={runtime}
          plugin={installed}
          section={params.section}
          from={params.from}
          draft={draft}
          onSection={key => setTab("settings", key)}
        />
      ),
    });
  if (installed?.info.permissions?.length)
    tabs.push({
      key: "permissions",
      label: t("detail.permissions"),
      children: (
        <PluginPermissionsTab
          broker={runtime.permissions}
          data={runtime.data}
          pluginId={installed.info.id}
          permissions={installed.info.permissions}
          active={installed.info.state === "active"}
        />
      ),
    });
  if (installed?.info.backend)
    tabs.push({
      key: "backend",
      label: t("detail.backend"),
      children: <PluginBackendPanel pluginId={installed.info.id} />,
    });
  if (changelog)
    tabs.push({
      key: "changelog",
      label: t("detail.changelog"),
      children: <PluginMarkdown source={changelog} />,
    });
  tabs.push({
    key: "versions",
    label: t("detail.versions"),
    children: (
      <VersionsTab runtime={runtime} pluginId={params.pluginId} plugin={installed} entry={entry} />
    ),
  });
  if (entry)
    tabs.push({
      key: "community",
      label: t("detail.community"),
      children: <PluginCommunityTab key={params.pluginId} pluginId={params.pluginId} />,
    });
  const tab = tabs.find(item => item.key === params.tab)?.key ?? "readme";

  return (
    <Paper>
      <div className="mb-4 empty:hidden">
        <RestartBar count={pendingCount(runtime)} />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_280px] grid-rows-[minmax(0,1fr)] gap-10">
        <div className="flex min-h-0 min-w-0 flex-col">
          <Header runtime={runtime} id={params.pluginId} plugin={installed} entry={entry} />
          <Tabs<DetailTab>
            className="mt-5 min-h-0 flex-1"
            panelClassName="flex min-h-0 flex-1 flex-col"
            activeKey={tab}
            onChange={key => setTab(key)}
            items={tabs.map(item => ({
              ...item,
              children: (
                <FadeScroll key={item.key} className="-mx-1 min-h-0 flex-1 px-1">
                  {item.children}
                </FadeScroll>
              ),
            }))}
          />
        </div>
        <FadeScroll className="min-h-0">
          <Aside
            runtime={runtime}
            id={params.pluginId}
            plugin={installed}
            entry={entry}
            release={release.data}
          />
        </FadeScroll>
      </div>
    </Paper>
  );
}

function Paper({ children }: { children: ReactNode }) {
  usePluginI18n();
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 flex-col pt-6 pr-[30px] pb-6 pl-9">{children}</div>
      </div>
    </div>
  );
}

function Header({
  runtime,
  id,
  plugin,
  entry,
}: {
  runtime: DesktopPluginRuntime;
  id: string;
  plugin?: InstalledPlugin;
  entry?: PluginCatalogEntry;
}) {
  const { locale } = usePluginI18n();
  const name = resolvePluginMetadata(
    {
      name: plugin?.info.name ?? entry?.name ?? id,
      i18n: plugin?.info.i18n ?? entry?.i18n,
    },
    locale
  ).name;
  const description = entry ? resolvePluginMetadata(entry, locale).description : "";
  return (
    <>
      <div className="flex items-center gap-[18px]">
        <PluginIcon id={id} name={name} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] leading-[1.3] font-semibold">{name}</h1>
          <div className="text-tau-meta text-ink-2 mt-1 flex flex-wrap items-center gap-2">
            {entry && <span>@{entry.publisher.login}</span>}
            <span className="tabular-nums">{plugin?.info.version ?? entry?.latest.version}</span>
            {plugin && <SourceChip source={plugin.source} />}
            {plugin && (
              <span>
                {plugin.packageKind
                  ? STATIC_PACKAGE_LABELS[plugin.packageKind].state
                  : STATE_LABELS[plugin.info.state]}
              </span>
            )}
          </div>
        </div>
        {plugin ? (
          <InstalledActions runtime={runtime} plugin={plugin} entry={entry} displayName={name} />
        ) : (
          entry && (
            <InstallButton
              name={name}
              state={installState(
                entry,
                undefined,
                runtime.local?.updates.find(u => u.id === id)
              )}
            />
          )
        )}
      </div>
      {description && <p className="text-tau-body text-ink-2 mt-3 max-w-[70ch]">{description}</p>}
    </>
  );
}

function InstalledActions({
  runtime,
  plugin,
  entry,
  displayName,
}: {
  runtime: DesktopPluginRuntime;
  plugin: InstalledPlugin;
  entry?: PluginCatalogEntry;
  displayName: string;
}) {
  usePluginI18n();
  const control = usePluginControl(runtime, plugin);
  const [uninstalling, setUninstalling] = useState(false);
  const { navigator } = usePage();
  const state = entry ? installState(entry, plugin, plugin.update) : undefined;
  const error =
    plugin.info.state === "restart-required"
      ? installedPluginError(plugin)
      : control.error || installedPluginError(plugin) || plugin.update?.error;
  return (
    <div className="flex flex-none flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        {plugin.update?.pendingVersion ? (
          <StagedChip version={plugin.update.pendingVersion} />
        ) : (
          state?.kind === "update" && <InstallButton name={displayName} state={state} />
        )}
        {plugin.packageKind ? (
          <span className="text-tau-meta text-ink-2">
            {STATIC_PACKAGE_LABELS[plugin.packageKind].kind}
          </span>
        ) : (
          <Switch
            aria-label={t(plugin.enabled ? "center.disablePlugin" : "center.enablePlugin", {
              name: displayName,
            })}
            checked={plugin.enabled}
            disabled={!control.canToggle}
            onCheckedChange={() => void control.toggle()}
          />
        )}
        <PluginMenu
          runtime={runtime}
          plugin={plugin}
          control={control}
          onUninstall={() => setUninstalling(true)}
        />
      </div>
      {error && (
        <p role="alert" className="text-tau-meta text-danger max-w-[320px] text-right">
          {error}
        </p>
      )}
      <UninstallDialog
        name={displayName}
        open={uninstalling}
        onOpenChange={setUninstalling}
        onConfirm={async purge => {
          if (await control.uninstall(purge)) navigator.push("plugins", { tab: "installed" });
        }}
      />
    </div>
  );
}

/** 插件声明的设置：只在启用时挂载，按分组切换，停用后保留已保存的值。 */
function SettingsTab({
  runtime,
  plugin,
  section,
  from,
  draft,
  onSection,
}: {
  runtime: DesktopPluginRuntime;
  plugin: InstalledPlugin;
  section?: string;
  from?: string;
  draft: SettingsDraftController;
  onSection: (key: PluginSettingsKey) => void;
}) {
  usePluginI18n();
  const region = useRef<HTMLElement | null>(null);
  const sections = runtime.listSettings().filter(item => item.context.pluginId === plugin.info.id);
  const active = section ? sections.find(item => item.key === section) : sections[0];

  if (plugin.info.state !== "active")
    return <p className="text-tau-body text-ink-2">{t("detail.settingsUnavailable")}</p>;

  const returnTo = SETTINGS_SECTIONS.find(item => item.key === from);
  return (
    <div className="min-w-0">
      {returnTo && (
        <div className="bg-accent-soft text-accent-text text-tau-meta mb-5 flex items-center gap-2 rounded-[12px] px-3 py-2">
          <ArrowLeft size={14} className="flex-none" />
          <span className="min-w-0 flex-1">
            {t("detail.fromSettings", { section: returnTo.label })}
          </span>
          <Button size="sm" onClick={() => useSettingsStore.getState().openSettings(returnTo.key)}>
            {t("detail.returnSettings", { section: returnTo.label })}
          </Button>
        </div>
      )}
      <PluginAISettings pluginId={plugin.info.id} />
      {sections.length > 1 && (
        <nav aria-label={t("detail.settingsGroups")} className="mb-4 flex flex-wrap gap-2">
          {sections.map(item => (
            <Button
              key={item.key}
              size="sm"
              variant={item === active ? "soft" : "ghost"}
              aria-current={item === active ? "page" : undefined}
              onClick={() => onSection(item.key)}
            >
              {item.definition.title}
            </Button>
          ))}
        </nav>
      )}
      {active ? (
        // 标题由卡头或分组导航承担，这里不再重复插件名
        <SettingsDraftProvider controller={draft}>
          <section ref={region} aria-label={active.definition.title}>
            <PluginSettingsView section={active} />
          </section>
          <SettingsDraftBar controller={draft} region={region} />
          <SettingsLeaveDialog controller={draft} title={active.definition.title} />
        </SettingsDraftProvider>
      ) : section ? (
        <PluginSettingsView />
      ) : (
        <p className="text-tau-body text-ink-2">{t("detail.noSettings")}</p>
      )}
    </div>
  );
}

function VersionsTab({
  runtime,
  pluginId,
  plugin,
  entry,
}: {
  runtime: DesktopPluginRuntime;
  pluginId: string;
  plugin?: InstalledPlugin;
  entry?: PluginCatalogEntry;
}) {
  const { locale } = usePluginI18n();
  const versions = usePluginVersions(pluginId, Boolean(entry));
  const rows = versionRows(plugin, versions.data, entry);
  return (
    <div className="min-w-0">
      {rows.map(row => (
        <VersionRow
          key={row.version}
          version={row.version}
          note={row.notes.map(note => versionNote(note, locale)).join(" · ")}
        >
          {row.action && plugin && (
            <VersionAction runtime={runtime} plugin={plugin} action={row.action} />
          )}
        </VersionRow>
      ))}
      {entry && versions.isPending && (
        <p className="text-tau-sm text-ink-3 mt-3">{t("detail.loadingVersions")}</p>
      )}
      {versions.error && (
        <p className="text-tau-sm text-ink-3 mt-3">{t("detail.versionsUnavailable")}</p>
      )}
      <p className="text-tau-sm text-ink-3 mt-3">{t("detail.versionsHint")}</p>
    </div>
  );
}

function VersionAction({
  runtime,
  plugin,
  action,
}: {
  runtime: DesktopPluginRuntime;
  plugin: InstalledPlugin;
  action: NonNullable<VersionRowModel["action"]>;
}) {
  usePluginI18n();
  const control = usePluginControl(runtime, plugin);
  const update = plugin.update;
  return (
    <>
      {control.error && (
        <span role="alert" className="text-tau-meta text-danger">
          {control.error}
        </span>
      )}
      {action === "cancel-update" ? (
        <Button variant="ghost" size="sm" onClick={() => void control.cancelUpdate()}>
          {t("common.cancel")}
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          disabled={update?.pending || update?.blocked}
          onClick={() => void control.restorePrevious()}
        >
          {t("detail.restoreVersion")}
        </Button>
      )}
    </>
  );
}

function VersionRow({
  version,
  note,
  children,
}: {
  version: string;
  note: string;
  children?: ReactNode;
}) {
  usePluginI18n();
  return (
    <div className="flex items-center gap-3 px-1 py-3 shadow-[0_1px_0_var(--tau-line-2)]">
      <b className="w-20 text-[13.5px] font-semibold tabular-nums">{version}</b>
      <span className="text-tau-meta text-ink-2 flex-1">{note}</span>
      {children}
    </div>
  );
}

function Aside({
  runtime,
  id,
  plugin,
  entry,
  release,
}: {
  runtime: DesktopPluginRuntime;
  id: string;
  plugin?: InstalledPlugin;
  entry?: PluginCatalogEntry;
  release?: PluginRelease;
}) {
  const { locale } = usePluginI18n();
  const active = plugin?.info.state === "active";
  const registered = active ? runtime.host.listContributions(id) : {};
  const contributions = Object.entries(CONTRIBUTION_LABELS).flatMap(([kind, label]) => {
    const count = registered[kind as keyof typeof registered] ?? 0;
    return count > 0 ? [{ kind, label, count }] : [];
  });
  const info: [string, ReactNode][] = [
    [t("detail.pluginId"), <span className="font-tau-mono text-[12px]">{id}</span>],
  ];
  if (plugin) info.push([t("detail.currentVersion"), plugin.info.version]);
  if (entry?.categories?.length)
    info.push([
      t("category.label"),
      <span className="flex flex-wrap gap-1.5">
        {entry.categories.map(category => (
          <CategoryTag key={category} category={category} />
        ))}
      </span>,
    ]);
  const declaredLocales =
    release?.content.manifest.locales ?? entry?.locales ?? plugin?.info.locales;
  if (declaredLocales?.length) {
    const labels = formatPluginLocales(declaredLocales, locale);
    info.push([
      t("detail.languages"),
      <span className="whitespace-normal">
        {labels.join(locale.startsWith("zh") ? "、" : ", ")}
      </span>,
    ]);
  }
  if (entry) {
    info.push([t("detail.requireApp"), `≥ ${(entry.compatible ?? entry.latest).minAppVersion}`]);
    info.push([t("detail.size"), formatSize((entry.compatible ?? entry.latest).size)]);
    info.push([
      t("detail.published"),
      new Date(entry.latest.publishedAt).toLocaleDateString(locale),
    ]);
  }
  if (entry) {
    const portalUrl = pluginPortalUrl(id);
    info.push([
      t("detail.page"),
      <button
        type="button"
        className="text-accent-text inline-flex max-w-full items-center gap-1"
        onClick={() => void openExternal(portalUrl)}
      >
        <ExternalLink className="size-3.5 flex-none" strokeWidth={1.75} />
        <span className="truncate">{portalUrl.replace(/^https:\/\//, "")}</span>
      </button>,
    ]);
  }
  if (release?.repository)
    info.push([
      t("detail.source"),
      <button
        type="button"
        className="text-accent-text inline-flex items-center gap-1 truncate"
        onClick={() => void openExternal(release.repository)}
      >
        <Github className="size-3.5 flex-none" strokeWidth={1.75} />
        <span className="truncate">
          {release.repository.replace(/^https:\/\/github\.com\//, "")}
        </span>
      </button>,
    ]);
  if (release)
    info.push([
      "SHA-256",
      <span className="font-tau-mono text-[12px]">{release.sha256.slice(0, 12)}…</span>,
    ]);
  return (
    <aside className="flex flex-col gap-6 pt-1">
      <div>
        <h4 className="text-tau-sm text-ink-3 mb-2 font-medium">{t("detail.info")}</h4>
        <dl className="text-tau-meta grid grid-cols-[84px_minmax(0,1fr)] gap-y-2">
          {info.map(([label, value], index) => (
            <div key={index} className="contents">
              <dt className="text-ink-2">{label}</dt>
              <dd className="min-w-0 truncate">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {plugin && (
        <div>
          <h4 className="text-tau-sm text-ink-3 mb-2 font-medium">{t("detail.provides")}</h4>
          {contributions.length ? (
            <ul className="text-tau-meta flex flex-col gap-1.5">
              {contributions.map(({ kind, count, label }) => (
                <li key={kind} className="flex flex-col gap-0.5">
                  <span className="flex items-center justify-between gap-2">
                    <span>{label}</span>
                    {count > 1 && <span className="text-ink-3 tabular-nums">{count}</span>}
                  </span>
                  {CONTRIBUTION_HINTS[kind as keyof typeof CONTRIBUTION_HINTS] && (
                    <span className="text-ink-3 leading-normal">
                      {CONTRIBUTION_HINTS[kind as keyof typeof CONTRIBUTION_HINTS]}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-tau-meta text-ink-3 flex items-center gap-2">
              <Layers className="size-3.5" strokeWidth={1.75} />
              {plugin.packageKind === "template"
                ? t("detail.templateHint")
                : plugin.packageKind === "skills"
                  ? t("detail.skillHint")
                  : active
                    ? t("detail.noContributions")
                    : t("detail.enableToSee")}
            </p>
          )}
        </div>
      )}
      <div className="bg-warn-soft text-tau-sm text-ink-2 flex gap-2.5 rounded-[var(--tau-radius-md)] p-3 leading-[1.6]">
        <ShieldAlert className="text-warn mt-0.5 size-4 flex-none" strokeWidth={1.75} />
        <span>{t("detail.risk")}</span>
      </div>
    </aside>
  );
}

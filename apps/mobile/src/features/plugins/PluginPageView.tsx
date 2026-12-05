import { pluginControlsTranslator, usePluginControlsI18n } from "./controls.i18n";
import { MobileProviderSettings } from "./ProviderSettings";
import { useCallback, useMemo, useRef, useEffect, type ReactNode, type UIEvent } from "react";
import { normalizePageParams } from "@tau/plugins/host";
import type { PluginPageContext } from "@tau/plugins";
import { ErrorBoundary, Loading, PortalScope, UiHostProvider, UiProvider } from "@tau/ui";
import { PageHeader } from "../../components/PageHeader";
import { PluginSettingsCard } from "./components/PluginSettingsCard";
import { usePage } from "../../router";
import { usePageInstanceContext, usePageGuard } from "../../router/pageLifecycle";
import { useMobilePlugins, useMobilePluginStatus } from "../../app/plugins/context";
import { PluginComponentScope } from "../../app/plugins/component-scope";
import { PluginPageComponentScope } from "../../app/plugins/component-page-scope";
const t = pluginControlsTranslator.t;

/** 插件域页面外壳：全站 PageHeader 顶栏；header 传入时整体替换顶栏内容（如搜索展开态）。 */
export function PluginPageShell({
  title,
  actions,
  header,
  bleed = false,
  onScroll,
  children,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  header?: ReactNode;
  /** 通栏滚动布局：移除左右内边距并由内容区承接底部安全区（如详情页连续纸面）。 */
  bleed?: boolean;
  onScroll?: (event: UIEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  usePluginControlsI18n();
  const { navigator, entryId } = usePage();
  const { phase } = usePageInstanceContext();
  const registerDismiss = useCallback(
    (dismiss: () => void) => {
      if (phase !== "active") return () => undefined;
      return navigator.registerBackHandler(entryId, () => {
        dismiss();
        return true;
      });
    },
    [navigator, entryId, phase]
  );
  return (
    <div className="bg-page fixed inset-0">
      <div
        className={`mobile-kb-screen flex flex-col ${bleed ? "" : "pb-[var(--mobile-screen-safe-bottom)]"}`}
      >
        <PageHeader title={title} onBack={() => void navigator.goBack("ui")} actions={actions}>
          {header}
        </PageHeader>
        <div
          onScroll={onScroll}
          className={`min-h-0 flex-1 overflow-auto overscroll-y-contain ${bleed ? "flex flex-col" : "px-4"}`}
        >
          <PortalScope>
            <UiHostProvider registerDismiss={registerDismiss}>
              <UiProvider className="contents">{children}</UiProvider>
            </UiHostProvider>
          </PortalScope>
        </div>
      </div>
    </div>
  );
}

function PluginStarting() {
  const { t } = usePluginControlsI18n();
  return <Loading minHeight={240} label={t("page.pluginLoading")} />;
}

export function PluginPageView() {
  usePluginControlsI18n();
  const runtime = useMobilePlugins();
  const { phase } = useMobilePluginStatus();
  const { params, navigator, entryId } = usePage<{
    id: string;
    params: string;
  }>();
  const lifecycle = usePageInstanceContext();
  const page = runtime?.pages.get(params.id);
  const guards = useRef(new Set<() => boolean | Promise<boolean>>());
  usePageGuard(async () => {
    if (!page || !runtime?.active(page.context)) return true;
    for (const guard of guards.current) if (!(await guard())) return false;
    return true;
  });
  useEffect(
    () => () => {
      runtime?.pageStates.delete(entryId);
    },
    [runtime, entryId]
  );
  const current = useRef({ phase: lifecycle.phase, page });
  current.current = { phase: lifecycle.phase, page };
  const pageContext = useMemo<PluginPageContext>(
    () => ({
      isActive: () =>
        (navigator.getTopOverlay() ?? navigator.getActiveScreen())?.id === entryId &&
        current.current.phase === "active" &&
        !!page &&
        current.current.page === page &&
        !!runtime?.active(page.context),
      register: provider => {
        if (typeof provider !== "function") throw new Error("上下文提供器必须是函数");
        if (!page || !runtime?.active(page.context)) throw new Error("插件页面不可用");
        if (runtime.pageStates.has(entryId)) throw new Error("页面上下文已注册");
        runtime.pageStates.set(entryId, provider);
        return {
          dispose() {
            if (runtime.pageStates.get(entryId) === provider) runtime.pageStates.delete(entryId);
          },
        };
      },
      registerLeaveGuard: guard => {
        const entry = () => guard();
        guards.current.add(entry);
        return {
          dispose: () => {
            guards.current.delete(entry);
          },
        };
      },
      registerDismiss: dismiss => ({
        dispose: navigator.registerBackHandler(entryId, () => {
          if (!page || !runtime?.active(page.context)) return false;
          dismiss();
          return true;
        }),
      }),
    }),
    [page, runtime, navigator, entryId]
  );
  const cleanParams = useMemo(() => {
    try {
      return Object.freeze(normalizePageParams(JSON.parse(params.params)));
    } catch {
      return null;
    }
  }, [params.params]);
  const available = page && runtime?.active(page.context);
  const Component = page?.definition.component;
  return (
    <PluginPageShell
      title={available ? page.definition.title : phase === "starting" ? "" : t("page.unavailable")}
    >
      {!available && phase === "starting" ? (
        <PluginStarting />
      ) : available && !cleanParams ? (
        <p role="alert">{t("page.invalidParams")}</p>
      ) : available && Component && cleanParams ? (
        <ErrorBoundary key={page.generation}>
          <PluginComponentScope
            context={page.context}
            active={lifecycle.phase === "active"}
            activeNow={pageContext.isActive}
            registerLeaveGuard={pageContext.registerLeaveGuard}
          >
            <Component
              placement="page"
              context={page.context}
              params={cleanParams}
              pageContext={pageContext}
            />
          </PluginComponentScope>
        </ErrorBoundary>
      ) : (
        <p className="text-ink-2 py-6 text-[14px]">{t("page.disabled")}</p>
      )}
    </PluginPageShell>
  );
}

export function PluginSettingsView() {
  usePluginControlsI18n();
  const runtime = useMobilePlugins();
  const { phase } = useMobilePluginStatus();
  const { params } = usePage<{ id: string }>();
  const registered = runtime?.settings.get(params.id);
  const setting = registered;
  const Component = setting?.definition.component;
  return (
    <PluginPageShell title={setting?.definition.title ?? t("page.pluginSettings")}>
      {setting && runtime?.active(setting.context) ? (
        <ErrorBoundary>
          {setting.definition.target === "tts" ||
          setting.definition.target === "asr" ||
          setting.definition.target === "images" ? (
            <MobileProviderSettings entry={setting} />
          ) : Component ? (
            <PluginSettingsCard>
              <PluginPageComponentScope context={setting.context}>
                <Component context={setting.context} />
              </PluginPageComponentScope>
            </PluginSettingsCard>
          ) : null}
        </ErrorBoundary>
      ) : phase === "starting" ? (
        <PluginStarting />
      ) : (
        <p className="text-ink-2 py-6 text-[14px]">{t("page.enableSettings")}</p>
      )}
    </PluginPageShell>
  );
}

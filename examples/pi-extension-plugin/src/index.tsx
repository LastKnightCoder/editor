import { useEffect, useState } from "react";
import { definePlugin, useI18n, type PluginPageProps } from "@tau/plugins";
import { Button, SettingRow } from "@tau/ui";
import { PiPackageManager } from "./manager";
import { InstallJobs } from "./jobs";
import { Packages, type PackagesRuntime } from "./Packages";
import { object, type PackageSelection } from "./model";
import { messages } from "./i18n";
import "./styles.css";

declare const __PLUGIN_META__: { id: string; name: string; version: string };

/** 设置里只留一行摘要，完整管理在插件页。 */
function Summary({ runtime, open }: { runtime: PackagesRuntime; open(): void }) {
  const { t } = useI18n(messages);
  const [selections, setSelections] = useState<PackageSelection[]>();
  const [installing, setInstalling] = useState(0);
  useEffect(() => {
    let active = true;
    const stop = runtime.jobs.watch(snapshot => {
      setInstalling(
        snapshot.views.filter(view => view.state === "running" || view.state === "queued").length
      );
      void runtime.manager.selections().then(
        value => active && setSelections(value),
        () => undefined
      );
    });
    return () => {
      active = false;
      stop();
    };
  }, [runtime]);
  const enabled = selections?.filter(item => item.enabled).length ?? 0;
  const parts = [
    selections?.length
      ? t("summary.count", { total: selections.length, enabled })
      : selections && t("summary.none"),
    installing > 0 && t("summary.jobs", { count: installing }),
  ].filter(Boolean);
  return (
    <SettingRow title={t("title")} description={parts.join(" · ") || undefined}>
      <Button size="sm" onClick={open}>
        {t("summary.open")}
      </Button>
    </SettingRow>
  );
}

export default definePlugin({
  ...__PLUGIN_META__,
  i18n: messages,
  create: () => ({
    async activate(context) {
      const agent = await context.agentExtensions.runtime("agent/runtime.mjs");
      const manager = new PiPackageManager(context, agent);
      const runtime: PackagesRuntime = {
        context,
        manager,
        jobs: new InstallJobs(context, manager),
      };
      // 插件激活即核对一次，离页期间完成的安装也能及时应用。
      void runtime.jobs.sync();
      context.agentExtensions.register({
        id: "packages",
        list: call => manager.bundles(call.signal),
        async prepare(request, call) {
          const bundle = (await manager.bundles(call.signal)).find(
            bundle => bundle.extensionId === request.extensionId
          );
          if (!bundle || (request.revision && bundle.revision !== request.revision))
            throw new Error("原 Pi 扩展来源已移除或更新");
          return bundle;
        },
      });
      const page = context.pages.register({
        id: "packages",
        title: messages.ref("title"),
        component: (props: PluginPageProps) => (
          <Packages runtime={runtime} focusSource={props.params.focus === true} />
        ),
      });
      context.settings.register({
        id: "packages",
        title: messages.ref("title"),
        component: () => <Summary runtime={runtime} open={() => void page.open()} />,
      });
      context.commands.register({
        id: "open",
        title: messages.ref("title"),
        run: async input => {
          if (input !== null) {
            const value = object(input);
            if (value.action === "install") return manager.start(input);
            if (value.action === "apply") return manager.apply(input);
            if (value.action === "edit") return manager.edit(input);
            throw new Error(context.i18n.t("error.unknownAction"));
          }
          await page.open();
          return null;
        },
      });
      context.commands.register({
        id: "install",
        title: messages.ref("command.install"),
        run: async () => {
          await page.open({ focus: true });
          return null;
        },
      });
    },
  }),
});

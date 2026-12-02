import { aboutTranslator, useAboutI18n } from "../about/i18n";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleHelp } from "lucide-react";
import { IconButton, Popover, SettingRow, Switch } from "@tau/ui";
import { hardwareAccelerationCommands } from "@/commands/contracts/hardware-acceleration";
import { SettingsGroup } from "../components/SettingsGroup";

export function GraphicsGroup() {
  useAboutI18n();
  const query = useQuery({
    queryKey: ["settings", "hardware-acceleration"],
    queryFn: () => hardwareAccelerationCommands.read.call(),
    refetchOnWindowFocus: true,
  });
  const mutation = useMutation({
    mutationFn: (enabled: boolean) => hardwareAccelerationCommands.update.call(enabled),
    onSettled: () => query.refetch(),
  });
  const data = query.data;
  const error = mutation.error ?? query.error;

  return (
    <SettingsGroup title={aboutTranslator.t("graphics.title")}>
      {data ? (
        <>
          <SettingRow
            title={
              <span className="inline-flex items-center gap-1">
                {aboutTranslator.t("graphics.hardwareAcceleration")}
                <Popover
                  placement="bottom-start"
                  className="w-[340px]"
                  trigger={
                    <IconButton
                      className="text-ink-3 size-6"
                      aria-label={aboutTranslator.t("graphics.helpTitle")}
                    >
                      <CircleHelp size={15} strokeWidth={1.75} aria-hidden="true" />
                    </IconButton>
                  }
                >
                  <Popover.Header>{aboutTranslator.t("graphics.helpTitle")}</Popover.Header>
                  <Popover.Body className="space-y-2">
                    <p>{aboutTranslator.t("graphics.enabledEffect")}</p>
                    <p>{aboutTranslator.t("graphics.disabledEffect")}</p>
                    <p>{aboutTranslator.t("graphics.advice")}</p>
                  </Popover.Body>
                </Popover>
              </span>
            }
            description={aboutTranslator.t("graphics.hardwareAccelerationHint")}
          >
            <Switch
              aria-label={aboutTranslator.t("graphics.hardwareAcceleration")}
              checked={data.enabled}
              disabled={mutation.isPending}
              onCheckedChange={enabled => mutation.mutate(enabled)}
            />
          </SettingRow>
          {data.restartRequired && (
            <p role="status" className="text-tau-meta text-ink-2">
              {aboutTranslator.t("graphics.restart")}
            </p>
          )}
        </>
      ) : (
        !error && (
          <p className="text-tau-meta text-ink-2">{aboutTranslator.t("graphics.loading")}</p>
        )
      )}
      {error && (
        <p role="alert" className="text-tau-meta text-warn">
          {error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : aboutTranslator.t("error.save")}
        </p>
      )}
    </SettingsGroup>
  );
}

import { Button } from "@tau/ui";
import type { UnavailableStatus } from "./api";
import { t } from "./i18n";
import { CloudOffIcon, EyeOffIcon, LinkOffIcon, ShieldAlertIcon } from "./icons";

const ICONS = {
  not_found: LinkOffIcon,
  cancelled: EyeOffIcon,
  disabled: ShieldAlertIcon,
  unavailable: CloudOffIcon,
} as const;

/** 无法查看时只说明结果：不显示标题、作者或任何正文片段。 */
export function StatusPage({ status }: { status: UnavailableStatus }) {
  const Icon = ICONS[status];
  return (
    <main className="share-status">
      <div>
        <Icon className="share-status-icon" width={30} height={30} />
        <h1>{t(`status.${status}.title`)}</h1>
        <p>{t(`status.${status}.body`)}</p>
        {status === "unavailable" ? (
          <Button
            variant="secondary"
            className="share-status-action"
            onClick={() => location.reload()}
          >
            {t("status.reload")}
          </Button>
        ) : (
          <div className="share-status-home">{location.host}</div>
        )}
      </div>
    </main>
  );
}

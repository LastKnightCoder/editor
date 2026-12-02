import { readFileSync } from "node:fs";
import ts from "@typescript/typescript6";

const filename = new URL("./wrangler.production.jsonc", import.meta.url);
const result = ts.parseConfigFileTextToJson(filename.pathname, readFileSync(filename, "utf8"));
const config = result.config;
const database = config?.d1_databases?.[0];
const services = Object.fromEntries(
  (config?.services ?? []).map(item => [item.binding, `${item.service}#${item.entrypoint}`])
);
if (
  result.error ||
  config?.name !== "tau-admin" ||
  database?.database_name !== "tau-admin" ||
  !/^[a-f0-9-]{36}$/.test(database?.database_id ?? "") ||
  database.database_id === "00000000-0000-0000-0000-000000000000" ||
  !config.account_id ||
  config.vars?.ADMIN_ORIGIN !== "https://admin.taunote.app" ||
  !/^\d+(,\d+)*$/.test(config.vars?.ADMIN_GITHUB_IDS ?? "") ||
  services.SHARE !== "tau-share#AdminApi" ||
  services.ANALYTICS !== "tau-analytics#AdminApi" ||
  services.FEEDBACK !== "tau-plugin-portal-api#AdminApi"
) {
  throw new Error(
    "正式配置未就绪：请创建独立 tau-admin D1 并填写真实 ID，核对白名单、后台源与三个服务绑定，再部署。"
  );
}

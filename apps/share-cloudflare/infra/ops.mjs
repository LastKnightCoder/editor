import { execFileSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import ts from "@typescript/typescript6";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(packageRoot, "../..");
const configPath = "infra/wrangler.production.jsonc";
const parsed = ts.parseConfigFileTextToJson(
  configPath,
  await readFile(path.join(packageRoot, configPath), "utf8")
);
if (parsed.error) throw new Error("无法解析正式配置");
const config = parsed.config;
const [action = "help", ...flags] = process.argv.slice(2);
const execute = flags.includes("--execute");
const version = flags.find(flag => flag.startsWith("--version="))?.slice(10);
if (flags.some(flag => flag !== "--execute" && !flag.startsWith("--version=")))
  throw new Error("未知参数");
const help = `用法：node apps/share-cloudflare/infra/ops.mjs <命令> [--execute]
默认仅打印计划，不调用云端、不构建、不修改数据。
  verify    类型检查、测试、正式配置打包（不部署）
  status    登录账号、Worker 版本、D1 迁移、R2 公开地址状态、Secrets 名称
  buckets   补建私有桶 tau-share-objects（已存在则跳过），为 staging/ 加 1 天生命周期兜底
  backup    导出 tau-share D1 到仓库外的私有备份目录
  migrate   备份后应用正式迁移，不隐式发布代码
  deploy    检查、测试、构建阅读页后发布 Worker，不隐式迁移
  rollback  --version=<Worker 版本 UUID>，只回退 Worker，不回退数据库
  help      此说明`;
if (action === "help") {
  console.log(help);
  process.exit(0);
}
const database = config.d1_databases.find(item => item.binding === "DB");
if (
  !config.account_id ||
  !/^[0-9a-f-]{36}$/.test(database.database_id) ||
  database.database_id.startsWith("00000000")
)
  throw new Error(
    "正式配置不完整：先创建 D1 tau-share 并在 wrangler.production.jsonc 填写 database_id"
  );
const bucket = config.r2_buckets.find(item => item.binding === "OBJECTS").bucket_name;
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDirectory = path.join(os.homedir(), ".local/share/tau/share/backups");
const backupFile = path.join(backupDirectory, `${stamp}.sql`);
const env = {
  ...process.env,
  pnpm_config_verify_deps_before_run: "warn",
  CLOUDFLARE_ACCOUNT_ID: config.account_id,
};
const cf = (...args) => ["exec", "wrangler", ...args, "--config", configPath];
const checks = [["exec", "tsc", "--noEmit", "-p", "tsconfig.json"], ["test"]];
const backup = cf("d1", "export", "tau-share", "--remote", "--output", backupFile);
const plans = {
  verify: [...checks, ["build:web"], cf("deploy", "--dry-run", "--outdir", "dist/worker")],
  status: [
    cf("whoami"),
    cf("deployments", "list"),
    cf("d1", "migrations", "list", "tau-share", "--remote"),
    cf("r2", "bucket", "dev-url", "get", bucket),
    cf("r2", "bucket", "lifecycle", "list", bucket),
    cf("secret", "list"),
  ],
  buckets: [
    cf("r2", "bucket", "create", bucket),
    cf(
      "r2",
      "bucket",
      "lifecycle",
      "add",
      bucket,
      "staging-expiry",
      "staging/",
      "--expire-days",
      "1",
      "--force"
    ),
  ],
  backup: [backup],
  migrate: [backup, cf("d1", "migrations", "apply", "tau-share", "--remote")],
  deploy: [
    ...checks,
    ["build:web"],
    cf("deploy", "--dry-run", "--outdir", "dist/worker"),
    cf("deploy"),
  ],
  rollback: [cf("rollback", version ?? "<需要版本UUID>", "--message", "经运维确认回退至指定版本")],
};
if (!(action in plans)) throw new Error(help);
if (version && action !== "rollback") throw new Error("仅 rollback 接受 --version");
if (action === "rollback" && version && !/^[a-f0-9-]{36}$/i.test(version))
  throw new Error("版本 UUID 无效");
console.log(`目标：${config.name}；账号：${config.account_id}；站点：${config.vars.PUBLIC_ORIGIN}`);
for (const args of plans[action])
  console.log("pnpm " + args.map(arg => JSON.stringify(arg)).join(" "));
if (!execute) {
  console.log("仅预览；确认计划后加 --execute 执行。");
  process.exit(0);
}
if (["deploy", "migrate", "rollback"].includes(action)) {
  if (execFileSync("git", ["status", "--porcelain"], { cwd: repoRoot, encoding: "utf8" }).trim())
    throw new Error("工作区有未提交改动；先提交待发布内容，再执行正式变更");
}
if (action === "rollback" && !version) throw new Error("必须指定 --version，禁止隐式回退未知版本");
process.umask(0o077);
if (["backup", "migrate"].includes(action))
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
const run = args =>
  execFileSync("pnpm", args, {
    cwd: packageRoot,
    env,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
for (const args of plans[action]) {
  if (action === "buckets" && args.includes("create")) {
    try {
      execFileSync("pnpm", cf("r2", "bucket", "info", bucket), {
        cwd: packageRoot,
        env,
        stdio: "pipe",
      });
      console.log(`R2 桶 ${bucket} 已存在，跳过创建。`);
      continue;
    } catch {
      /* 不存在则创建 */
    }
  }
  if (args.includes("export") && args.includes("d1")) {
    try {
      execFileSync("pnpm", args, { cwd: packageRoot, env, stdio: ["inherit", "pipe", "pipe"] });
    } catch {
      throw new Error("D1 备份失败，已停止；未输出可能包含临时下载凭据的 CLI 响应");
    }
    console.log(`D1 备份已保存：${backupFile}`);
    continue;
  }
  run(args);
}

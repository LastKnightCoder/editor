import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const origin = "https://analytics.taunote.app";
const website = "https://tau-website-cvr.pages.dev";
const marker = `deploy-check-${randomBytes(6).toString("hex")}`;
const installation = randomUUID();
const report = { tested_at: new Date().toISOString(), origin, marker, checks: [] };
const request = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
const check = name => report.checks.push(name);
let failure;
// 管理查询只经统一管理后台的服务绑定可达，远端核对直接读 D1 中本次测试标识的记录
const d1 = sql => {
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "tau-analytics",
      "--remote",
      "--json",
      "--config",
      "infra/wrangler.production.jsonc",
      "--command",
      sql,
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 }
  );
  if (result.status !== 0) throw new Error("D1 查询失败");
  return JSON.parse(result.stdout)[0]?.results ?? [];
};

try {
  const health = await request(origin + "/health");
  assert.equal(health.status, 200);
  assert.equal((await health.json()).data.ok, true);
  for (const pathname of ["/v1/admin/overview", "/v1/admin/login", "/"])
    assert.equal((await request(origin + pathname)).status, 404);
  check("健康检查，公网不再开放管理接口与后台页面");

  const version = `0.0.0-${marker}`;
  const payload = {
    schema_version: 1,
    product: "tau-desktop",
    environment: "development",
    installation_id: installation,
    app_version: version,
    reported_at: new Date().toISOString(),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await request(origin + "/v1/versions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, {
      app_version: version,
      reported_at: payload.reported_at,
    });
  }
  check("最小版本上报及重复确认");
  assert.equal(
    (await request(origin + "/v1/events/batch", { method: "POST", body: "{}" })).status,
    410
  );
  check("行为采集接口已停用");

  const observed = d1(
    `SELECT app_version FROM installation_versions WHERE product='tau-desktop' AND environment='development' AND installation_id='${installation}'`
  );
  assert.deepEqual(
    observed.map(row => row.app_version),
    [version]
  );
  check("版本观测落库且重复上报不新增记录");

  const preflight = await request(origin + "/v1/versions", {
    method: "OPTIONS",
    headers: { Origin: website, "Access-Control-Request-Method": "POST" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), website);
  assert.equal(
    (
      await request(origin + "/v1/versions", {
        method: "OPTIONS",
        headers: { Origin: "https://invalid.example" },
      })
    ).status,
    403
  );
  check("官网来源放行及其他来源拒绝");

  const feed = await request("https://dl.taunote.app/desktop/latest.yml");
  assert.equal(feed.status, 200);
  const artifact = (await feed.text())
    .match(/^path:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, "");
  assert.ok(artifact && /^Tau-v[a-zA-Z0-9.-]+\.exe$/.test(artifact));
  report.artifact = artifact;
  const userAgent = `TauDeploymentCheck/${marker}`;
  const downloadUrl = `${origin}/v1/downloads/${encodeURIComponent(artifact)}?channel=${marker}`;
  const head = await request(downloadUrl, {
    method: "HEAD",
    redirect: "manual",
    headers: { "User-Agent": userAgent },
  });
  assert.equal(head.status, 302);
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await request(downloadUrl, {
      redirect: "manual",
      headers: { "User-Agent": userAgent },
    });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("Location"), `https://dl.taunote.app/desktop/${artifact}`);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  const [row] = d1(`SELECT SUM(count) AS count FROM daily_downloads WHERE channel='${marker}'`);
  assert.equal(row?.count, 1);
  const bytes = await request(`https://dl.taunote.app/desktop/${artifact}`, {
    headers: { Range: "bytes=0-0", "User-Agent": userAgent },
  });
  if (bytes.status !== 206) {
    await bytes.body?.cancel();
    throw new Error("R2安装包范围读取验证失败");
  }
  assert.equal((await bytes.arrayBuffer()).byteLength, 1);
  check("R2对象校验、跳转、下载去重与实际文件1字节读取");
} catch (error) {
  failure = error;
} finally {
  const sql =
    [
      `DELETE FROM installation_versions WHERE product='tau-desktop' AND environment='development' AND installation_id='${installation}'`,
      `DELETE FROM download_receipts WHERE channel='${marker}'`,
      `DELETE FROM daily_downloads WHERE channel='${marker}'`,
    ].join("; ") + ";";
  const cleaned = spawnSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "tau-analytics",
      "--remote",
      "--config",
      "infra/wrangler.production.jsonc",
      "--command",
      sql,
    ],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 }
  );
  report.test_data_cleaned = cleaned.status === 0;
  if (!report.test_data_cleaned) failure ??= new Error("验证数据清理失败，请按报告marker检查");
  const directory = path.join(
    os.homedir(),
    ".local/share/tau/analytics/deployments",
    new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  );
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(directory, `${marker}.json`), JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
  });
}
console.log(JSON.stringify(report, null, 2));
if (failure) {
  console.error("远端验证未通过：" + failure.message);
  process.exitCode = 1;
}

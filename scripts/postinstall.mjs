// 桌面使用带复制端口的 Node-API 构建；服务器的独立 SQLite 实例继续自检 Node ABI。
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureNodeSqlite } from "./ensure-node-sqlite.mjs";

try {
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("./ensure-desktop-sqlite.mjs", import.meta.url)), "--force"],
    { stdio: "inherit" }
  );
} catch {
  console.warn("[postinstall] 桌面 SQLite 构建未完成，继续检查服务器 Node ABI");
}

if (!ensureNodeSqlite()) {
  // 恢复失败（离线等）不阻塞安装：用到前（测试、部署）会再次自检恢复
  console.warn(
    "[postinstall] 无法恢复 collaboration-server 的 Node ABI（网络受限？），测试前会重试"
  );
}

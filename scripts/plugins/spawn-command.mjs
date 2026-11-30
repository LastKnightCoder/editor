import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Windows 上 Node 不能直接 spawn 包管理器的 .cmd 包装器；改用当前 Node 执行 JS 入口，
 * 不经过 shell，保留含空格与中文路径的参数原样传递。其他平台原样返回。
 */
export function resolveCommand(command, args) {
  if (process.platform !== "win32" || !["pnpm", "npm"].includes(command)) return [command, args];
  const filenames = command === "npm" ? ["npm-cli.js"] : ["pnpm.mjs", "pnpm.cjs"];
  const candidates = [
    filenames.includes(path.basename(process.env.npm_execpath ?? ""))
      ? process.env.npm_execpath
      : undefined,
    ...[path.dirname(process.execPath), ...(process.env.PATH ?? "").split(path.delimiter)].flatMap(
      directory =>
        filenames.map(filename => path.join(directory, "node_modules", command, "bin", filename))
    ),
  ];
  const entry = candidates.find(candidate => candidate && existsSync(candidate));
  if (!entry) throw new Error(`未找到 ${command} 的 JS 入口（node_modules/${command}/bin）`);
  return [process.execPath, [entry, ...args]];
}

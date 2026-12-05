import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { LocalPluginPreferences, readLocalPluginState } from "../local-state";

const roots: string[] = [];
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "tau-local-state-"));
  roots.push(root);
  return { root, state: new LocalPluginPreferences(root) };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
it("首次加载只创建当前状态文件，旧文件不导入也不删除", async () => {
  const { root, state } = await setup();
  const oldFile = path.join(root, ".editor-enabled.json");
  await writeFile(oldFile, JSON.stringify({ "test.editor": true }));
  await state.load();
  expect(state.enabled("test.editor", false)).toBe(false);
  expect(await readLocalPluginState(root)).toEqual({ version: 1, enabled: {} });
  expect(JSON.parse(await readFile(oldFile, "utf8"))).toEqual({ "test.editor": true });
});
it("当前启用状态恢复", async () => {
  const { root, state } = await setup();
  const file = path.join(root, ".enabled.json");
  await writeFile(file, JSON.stringify({ version: 1, enabled: { "test.saved": true } }));
  await state.load();
  expect(state.enabled("test.saved", false)).toBe(true);
});
it.each([
  ["全零", Buffer.alloc(55)],
  ["截断", Buffer.from('{"version":1,"enabled":')],
  ["空值", Buffer.from("null")],
  ["无效状态", Buffer.from(JSON.stringify({ version: 1, enabled: { "test.saved": "bad" } }))],
])("%s清单保全原始字节后停用全部插件，重启后可重新启用", async (_name, invalid) => {
  const { root, state } = await setup();
  await state.load();
  await state.set("test.saved", true);
  await writeFile(path.join(root, ".enabled.json"), invalid);
  // 安装期间系统崩溃曾留下 55 字节全零清单，进而阻断数据库初始化。
  await expect(readLocalPluginState(root)).rejects.toThrow();
  await state.load();
  expect(state.enabled("test.saved", false)).toBe(false);
  const discarded = path.join(root, ".discarded");
  const backups = await readdir(discarded);
  expect(
    await Promise.all(backups.map(file => readFile(path.join(discarded, file))))
  ).toContainEqual(invalid);
  const restarted = new LocalPluginPreferences(root);
  await restarted.load();
  expect(restarted.enabled("test.saved", false)).toBe(false);
  await restarted.set("test.saved", true);
  expect((await readLocalPluginState(root)).enabled["test.saved"]).toBe(true);
});
it("落盘失败不改变内存意图，重试与重启保持一致", async () => {
  const { root, state } = await setup();
  await state.load();
  await state.set("test.ui", true);
  await rm(path.join(root, ".enabled.json"));
  await mkdir(path.join(root, ".enabled.json"));
  await expect(state.load()).rejects.toThrow();
  await expect(state.set("test.ui", false)).rejects.toThrow();
  expect(state.enabled("test.ui", false)).toBe(true);
  await rm(path.join(root, ".enabled.json"), { recursive: true });
  await state.set("test.ui", false);
  const restarted = new LocalPluginPreferences(root);
  await restarted.load();
  expect(restarted.enabled("test.ui", true)).toBe(false);
});
it("无法保全损坏清单时保留原文件与已加载的意图", async () => {
  const { root, state } = await setup();
  await state.load();
  await state.set("test.saved", true);
  const invalid = Buffer.alloc(55);
  await writeFile(path.join(root, ".enabled.json"), invalid);
  await writeFile(path.join(root, ".discarded"), "occupied");
  await expect(state.load()).rejects.toThrow();
  expect(await readFile(path.join(root, ".enabled.json"))).toEqual(invalid);
  expect(state.enabled("test.saved", false)).toBe(true);
});
it("卸载清除启用意图，重新发现默认停用", async () => {
  const { root, state } = await setup();
  await state.load();
  await state.set("test.ui", true);
  await state.forget("test.ui");
  expect(state.enabled("test.ui", false)).toBe(false);
  expect((await readLocalPluginState(root)).enabled).toEqual({});
});

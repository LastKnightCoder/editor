/** 模拟数据必须显式开启，且只允许开发服务器使用。 */
export function resolveMockFlag(env: { VITE_MOCK_API?: string; DEV: boolean }): boolean {
  const mock = env.VITE_MOCK_API === "true";
  if (mock && !env.DEV) throw new Error("构建产物禁止启用模拟接口（VITE_MOCK_API）");
  return mock;
}

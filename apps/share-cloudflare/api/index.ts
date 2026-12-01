import type { BackgroundTasks, Env } from "./platform";
import { handle, scheduled } from "./router";

export { AdminApi } from "./admin-entry";

export default {
  fetch: (request: Request, env: Env, context: BackgroundTasks) => handle(request, env, context),
  scheduled: (_event: unknown, env: Env, context: BackgroundTasks) =>
    context.waitUntil(scheduled(env)),
};

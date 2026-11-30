import Express, { type RequestHandler } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import type { LibraryRegistry } from "./registry";
import { containsPath } from "./files";
import { isServableStaticPath } from "../../modules/server-access";

/** 挂载身份绑定本次库位置；敏感文件和越界的真实路径在送入静态中间件前拒绝。 */
export function libraryStaticFiles(registry: LibraryRegistry): RequestHandler {
  const mounted = new Map<string, RequestHandler>();
  return (request, response, next) => {
    if (!request.path.startsWith("/libraries/")) {
      next();
      return;
    }
    const match = /^\/libraries\/([A-Za-z\d_-]{1,128})(\/[^?]*)$/.exec(request.path);
    if (!match || !isServableStaticPath(match[2])) {
      response.sendStatus(404);
      return;
    }
    const location = registry
      .snapshot()
      .libraries.find(item => !item.detached && item.locationId === match[1]);
    if (!location) {
      response.sendStatus(404);
      return;
    }
    void (async () => {
      let relative: string;
      try {
        relative = decodeURIComponent(match[2]);
      } catch {
        response.sendStatus(404);
        return;
      }
      const filename = path.resolve(location.root, "." + relative);
      if (!containsPath(location.root, filename)) {
        response.sendStatus(404);
        return;
      }
      const [root, real] = await Promise.all([fs.realpath(location.root), fs.realpath(filename)]);
      if (!containsPath(root, real) || !(await fs.stat(real)).isFile()) {
        response.sendStatus(404);
        return;
      }
      let serve = mounted.get(location.locationId);
      if (!serve) {
        serve = Express.static(location.root, { dotfiles: "deny", redirect: false });
        mounted.set(location.locationId, serve);
      }
      const original = request.url;
      request.url = request.url.replace(/^\/libraries\/[A-Za-z\d_-]+/, "");
      serve(request, response, error => {
        request.url = original;
        if (error) next(error);
        else response.sendStatus(404);
      });
    })().catch(error => {
      if (["ENOENT", "ENOTDIR"].includes(String(error?.code))) response.sendStatus(404);
      else next(error);
    });
  };
}

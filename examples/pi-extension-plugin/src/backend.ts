import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { defineBackend } from "@tau/plugins/backend";
import { agentJson } from "@tau/plugins/agent-protocol";
import { PiInstaller, defaultCacheRoot, publishFile } from "./installer";
import { object, text, parseInstallRequest, parseInstalledPackage } from "./model";
import { readPackage, digest } from "./snapshot";
import type { InstallRequest } from "./model";

/** 把安装器原文归到界面可解释的几类；原文仍随 error 返回，供查看详情。 */
function failureCode(error: string): string {
  if (/E404|404 Not Found|is not in this registry|No matching version/i.test(error))
    return "not-found";
  if (
    /Authentication failed|could not read Username|Permission denied \(publickey\)|E401|E403/i.test(
      error
    )
  )
    return "auth";
  if (
    /ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|network|Could not resolve host/i.test(
      error
    )
  )
    return "network";
  if (/package\.json/i.test(error) && /ENOENT|no such file|not found|missing/i.test(error))
    return "no-package";
  return "failed";
}

interface InstallTask {
  controller: AbortController;
  request: InstallRequest;
  started: boolean;
  startedAt?: number;
  done: Promise<void>;
}

export default defineBackend({
  create: () => ({
    activate(context) {
      const installer = new PiInstaller(defaultCacheRoot(context.pluginId), context.process);
      const jobs = new Map<string, InstallTask>();
      let installations = Promise.resolve();
      const changed = (operationId: string) => context.rpc.emit("job", { operationId });
      const schema = { parse: agentJson };
      const status = (operationId: string) => {
        const root = installer.rootFor(operationId);
        if (existsSync(join(root, "snapshot.json"))) {
          const snapshot = object(JSON.parse(readFileSync(join(root, "snapshot.json"), "utf8")));
          const installed = parseInstalledPackage({ ...snapshot, root });
          readPackage(installed);
          return agentJson({ state: "completed", package: installed });
        }
        if (existsSync(join(root, "failure.json"))) {
          const failure = object(JSON.parse(readFileSync(join(root, "failure.json"), "utf8")));
          return agentJson({
            state: failure.cancelled ? "canceled" : "failed",
            error: failure.error,
            ...(failure.cancelled ? {} : { code: failureCode(String(failure.error ?? "")) }),
          });
        }
        const job = jobs.get(operationId);
        if (job)
          return agentJson({
            state: "running",
            queued: !job.started,
            ...(job.startedAt ? { startedAt: job.startedAt } : {}),
          });
        return { state: existsSync(join(root, "job.json")) ? "interrupted" : "missing" };
      };
      context.register({
        async dispose() {
          console.info("[pi-extension] installer.shutdown.start", {
            pluginId: context.pluginId,
            pendingJobs: jobs.size,
          });
          for (const job of jobs.values()) job.controller.abort();
          await Promise.allSettled([...jobs.values()].map(job => job.done));
          console.info("[pi-extension] installer.shutdown.complete", {
            pluginId: context.pluginId,
          });
        },
      });
      context.rpc.register("install", { input: schema, output: schema }, input => {
        const value = object(input),
          operationId = text(value.operationId);
        const request = parseInstallRequest(value);
        const current = jobs.get(operationId);
        if (current && JSON.stringify(current.request) !== JSON.stringify(request)) {
          console.warn("[pi-extension] install.rejected", {
            operationId,
            reason: "REQUEST_CONFLICT",
          });
          throw new Error("同一安装身份不能替换来源");
        }
        try {
          installer.assertRequest(operationId, request);
        } catch (error) {
          console.warn("[pi-extension] install.rejected", {
            operationId,
            reason: "REQUEST_CONFLICT",
          });
          throw error;
        }
        if (jobs.has(operationId)) {
          console.info("[pi-extension] install.reused", { operationId });
          return status(operationId);
        }
        const controller = new AbortController();
        const job: InstallTask = {
          controller,
          request,
          started: false,
          done: Promise.resolve(),
        };
        jobs.set(operationId, job);
        const queuedAt = Date.now();
        console.info("[pi-extension] install.queued", { operationId, pendingJobs: jobs.size });
        job.done = installations
          .then(async () => {
            if (controller.signal.aborted || context.signal.aborted) {
              console.info("[pi-extension] install.skipped", {
                operationId,
                reason: "CANCELED_BEFORE_START",
              });
              return;
            }
            job.started = true;
            job.startedAt = Date.now();
            changed(operationId);
            console.info("[pi-extension] install.started", {
              operationId,
              queuedMs: Date.now() - queuedAt,
            });
            await installer.install(
              operationId,
              request,
              AbortSignal.any([context.signal, controller.signal])
            );
          })
          .then(
            () => undefined,
            error => {
              console.warn("[pi-extension] install.failed", {
                operationId,
                canceled: controller.signal.aborted || context.signal.aborted,
                errorType: error instanceof Error ? "Error" : typeof error,
                elapsedMs: Date.now() - queuedAt,
              });
            }
          )
          .finally(() => {
            jobs.delete(operationId);
            changed(operationId);
          });
        installations = job.done;
        return status(operationId);
      });
      context.rpc.register("status", { input: schema, output: schema }, input => {
        const value = object(input),
          operationId = text(value.operationId);
        if (value.request !== undefined) installer.assertRequest(operationId, value.request);
        return status(operationId);
      });
      context.rpc.register("cancel", { input: schema, output: schema }, async input => {
        const operationId = text(object(input).operationId),
          job = jobs.get(operationId);
        const startedAt = Date.now();
        console.info("[pi-extension] install.cancel.requested", {
          operationId,
          found: !!job,
          started: job?.started ?? false,
        });
        job?.controller.abort();
        if (job && !job.started)
          publishFile(
            join(installer.rootFor(operationId), "failure.json"),
            JSON.stringify({
              cancelled: true,
              fingerprint: digest(JSON.stringify(job.request)),
              error: "安装已取消",
            })
          );
        else await job?.done;
        const result = status(operationId);
        console.info("[pi-extension] install.cancel.complete", {
          operationId,
          state: object(result).state,
          elapsedMs: Date.now() - startedAt,
        });
        return result;
      });
      context.rpc.register("inspect", { input: schema, output: schema }, input =>
        agentJson(readPackage(parseInstalledPackage(input)))
      );
    },
  }),
});

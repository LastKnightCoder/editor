"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const workers = require("node:worker_threads");
const { syncBuiltinESMExports } = require("node:module");
const directory = process.env.TAU_CONTENT_PRODUCTION_DIRECTORY;
assert(directory);
const port = JSON.parse(fs.readFileSync(path.join(directory, "online-fixture.json"), "utf8")).port;
assert(Number.isSafeInteger(port) && port > 0);
const RealWorker = workers.Worker;
workers.Worker = class extends RealWorker {
  constructor(file, options) {
    if (path.basename(String(file)) === "content-import-worker.js" && options?.workerData?.online) {
      options = {
        ...options,
        workerData: { ...options.workerData, __tauOnlineFixturePort: port },
        execArgv: [
          ...(options.execArgv ?? []),
          "--require",
          path.join(__dirname, "online-http-fixture.cjs"),
        ],
      };
    }
    super(file, options);
  }
};
const mkdtemp = fs.promises.mkdtemp;
globalThis.__tauOnlineWorkspaces = [];
globalThis.__tauOnlineWorkspacesClosed = () =>
  globalThis.__tauOnlineWorkspaces.length > 0 &&
  globalThis.__tauOnlineWorkspaces.every(directory => !fs.existsSync(directory));
fs.promises.mkdtemp = async function (prefix, ...args) {
  const result = await mkdtemp.call(this, prefix, ...args);
  if (String(prefix).includes("tau-online-import-")) globalThis.__tauOnlineWorkspaces.push(result);
  return result;
};
syncBuiltinESMExports();
require("./bootstrap.cjs");

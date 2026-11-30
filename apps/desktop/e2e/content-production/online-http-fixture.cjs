"use strict";
// Only the isolated test bootstrap installs this hook. Production endpoints and app code are unchanged.
const assert = require("node:assert/strict");
const https = require("node:https"),
  http = require("node:http"),
  dns = require("node:dns/promises");
const { workerData } = require("node:worker_threads");
const { syncBuiltinESMExports } = require("node:module");
const port = workerData.__tauOnlineFixturePort;
assert(Number.isSafeInteger(port) && port > 0);
const hosts = new Set([
  "api.airtable.com",
  "api.notion.com",
  "v5.airtableusercontent.com",
  "media.example.com",
]);
dns.lookup = async hostname => {
  assert(hosts.has(hostname), "Unexpected fixture hostname");
  return [{ address: "93.184.216.34", family: 4 }];
};
https.request = (url, options, callback) => {
  assert(hosts.has(url.hostname), "Unexpected fixture endpoint");
  return http.request(
    {
      hostname: "127.0.0.1",
      port,
      path: url.pathname + url.search,
      method: options.method,
      headers: { ...options.headers, "x-fixture-host": url.hostname },
      agent: false,
    },
    callback
  );
};
syncBuiltinESMExports();

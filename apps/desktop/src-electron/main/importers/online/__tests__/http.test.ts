// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, readFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OnlineHttp, onlineUrl, publicOnlineAddress } from "../http";
import { response } from "./fixture";
import { parseOnlineImportRequest } from "../../../../../shared/content-import-online";

it("keeps opaque cursors intact, waits for provider retry-after and never sends the bearer token to an attachment redirect", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-api-http-"));
  try {
    const requests: { url: URL; headers: Record<string, string> }[] = [],
      waits: number[] = [];
    let attempt = 0;
    const client = new OnlineHttp(
      "notion",
      "private-token",
      () => {},
      async (url, options) => {
        requests.push({ url, headers: options.headers });
        if (url.hostname === "api.notion.com")
          return ++attempt === 1
            ? response({}, 429, { "retry-after": "2" })
            : response({ done: true });
        return url.pathname === "/first"
          ? response({}, 302, { location: "https://cdn.example.org/file" })
          : response(Buffer.from([0, 1, 2, 255]));
      },
      async milliseconds => {
        waits.push(milliseconds);
      },
      0
    );
    expect(await client.json("/v1/blocks/x/children?start_cursor=a%2Fb%2B%E4%B8%AD")).toEqual({
      done: true,
    });
    expect(waits).toEqual([2000]);
    expect(requests[1].url.searchParams.get("start_cursor")).toBe("a/b+中");
    expect(requests[1].headers).toMatchObject({
      Authorization: "Bearer private-token",
      "Notion-Version": "2026-03-11",
    });
    await client.download("https://media.example.org/first", join(directory, "asset"));
    expect(await readFile(join(directory, "asset"))).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(
      requests
        .filter(request => request.url.hostname !== "api.notion.com")
        .every(request => !("Authorization" in request.headers))
    ).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("refuses private destinations, over-budget responses and partial downloads without retaining partial files", async () => {
  for (const address of [
    "127.0.0.1",
    "10.4.3.2",
    "169.254.169.254",
    "100.64.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "2001:db8::1",
  ])
    expect(publicOnlineAddress(address)).toBe(false);
  for (const url of [
    "http://example.com",
    "https://user:pass@example.com",
    "https://localhost/a",
    "https://192.168.1.1/x",
    "https://example.com:8443/a",
  ])
    expect(() => onlineUrl(url)).toThrow();
  const directory = await mkdtemp(join(tmpdir(), "tau-api-budget-"));
  try {
    const client = new OnlineHttp(
      "airtable",
      "secret",
      () => {},
      async url =>
        url.hostname === "api.airtable.com"
          ? response(Buffer.alloc(8 * 1024 * 1024 + 1, 32))
          : {
              status: 200,
              header: () => undefined,
              cancel() {},
              body: (async function* () {
                yield Buffer.from("partial");
                throw new Error("interrupted");
              })(),
            },
      async () => {},
      0
    );
    await expect(client.json("/v0/base")).rejects.toThrow("8 MiB");
    const dense = new OnlineHttp(
      "notion",
      "secret",
      () => {},
      async () => response(Buffer.from("[" + "[],".repeat(150000) + "[]]")),
      async () => {},
      0
    );
    await expect(dense.json("/v1/pages/x")).rejects.toThrow("字段展开");
    await expect(
      client.download("https://media.example.org/file", join(directory, "partial"))
    ).rejects.toThrow("interrupted");
    expect(await readdir(directory)).toEqual([]);
    const redirected = new OnlineHttp(
      "airtable",
      "secret",
      () => {},
      async () => response({}, 302, { location: "https://127.0.0.1/" }),
      async () => {},
      0
    );
    await expect(
      redirected.download("https://media.example.org/file", join(directory, "blocked"))
    ).rejects.toThrow("私有网络");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("does not retry an expired credential and validates source identity separately from the token", async () => {
  let requests = 0;
  const client = new OnlineHttp(
    "notion",
    "secret",
    () => {},
    async () => {
      requests++;
      return response({}, 401);
    },
    async () => {},
    0
  );
  await expect(client.json("/v1/pages/x")).rejects.toThrow("令牌");
  expect(requests).toBe(1);
  const blocked = new OnlineHttp(
    "notion",
    "secret",
    () => {},
    async () => {
      requests++;
      return response(
        { additional_data: { rate_limit_reason: "public_api_request_blocked" } },
        429
      );
    },
    async () => {
      throw new Error("Must not retry a restricted connection");
    },
    0
  );
  await expect(blocked.json("/v1/pages/x")).rejects.toThrow("连接状态");
  expect(requests).toBe(2);
  expect(
    parseOnlineImportRequest({
      provider: "notion",
      source: "https://app.notion.com/p/10000000000040008000000000000001",
      token: " read-only ",
    }).source
  ).toBe("10000000-0000-4000-8000-000000000001");
  expect(() =>
    parseOnlineImportRequest({
      provider: "notion",
      source: "https://evil.com/10000000000040008000000000000001",
      token: "token",
    })
  ).toThrow();
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Only this isolated verifier process rewrites the fixture URL to its own bare repository. */
export function createAgentGitFixture(profile) {
  const root = join(profile, "git-fixture");
  mkdirSync(root, { recursive: true });
  const remote = join(root, "remote.git");
  const git = args =>
    execFileSync("git", args, {
      cwd: root,
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git(["init", "--bare", remote]);
  const url = "https://agent-verification.invalid/fixture.git";
  const previous = new Map();
  const set = (name, value) => {
    if (!previous.has(name)) previous.set(name, process.env[name]);
    process.env[name] = value;
  };
  const restore = () => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    previous.clear();
  };
  try {
    const count = Number(process.env.GIT_CONFIG_COUNT ?? 0);
    assert(Number.isSafeInteger(count) && count >= 0, "Invalid inherited Git configuration count");
    set("GIT_CONFIG_COUNT", String(count + 1));
    set(`GIT_CONFIG_KEY_${count}`, `url.${pathToFileURL(remote).href}.insteadOf`);
    set(`GIT_CONFIG_VALUE_${count}`, url);
    set("GIT_ALLOW_PROTOCOL", "file");
    git(["-c", "protocol.file.allow=never", "ls-remote", url]);
    const path = "proof/运行 证据.txt";
    const content = "Real Git publication from the native Agent module.\n";
    return {
      url,
      plan: { toUpload: [{ path, content, hash: "fixture" }], toDelete: [], unchanged: [] },
      verify() {
        assert.equal(git(["--git-dir", remote, "show", `verification:${path}`]), content);
        const commit = git(["--git-dir", remote, "rev-parse", "verification"]).trim();
        assert.match(commit, /^[a-f0-9]{40,64}$/);
        return { transport: "local-file-via-fixture-url-rewrite", remote, commit, path };
      },
      dispose: restore,
    };
  } catch (error) {
    restore();
    throw error;
  }
}

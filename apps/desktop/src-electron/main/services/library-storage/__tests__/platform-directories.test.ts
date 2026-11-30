// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertLibraryVolume, makeLibraryDirectoryPrivate } from "../platform-directories";
import { collectLibraryTree, copyLibraryTree } from "../tree";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "tau-library-acl-"));
});
afterEach(async () => {
  expect(path.dirname(path.resolve(root))).toBe(path.resolve(os.tmpdir()));
  expect(path.basename(root)).toMatch(/^tau-library-acl-/);
  await fs.rm(root, { recursive: true, force: true });
});

interface Permissions {
  protected: boolean;
  rules: string[];
  user: string;
  owner: string;
}
function nativeAcl(filename: string, grant?: string): Promise<Permissions> {
  const script = String.raw`
    $ErrorActionPreference='Stop'
    [Console]::InputEncoding=[Text.Encoding]::UTF8
    [Console]::OutputEncoding=[Text.Encoding]::UTF8
    $request=[Console]::In.ReadToEnd() | ConvertFrom-Json
    $directory=[IO.Directory]::Exists($request.path)
    $acl=if($directory){[IO.Directory]::GetAccessControl($request.path)}else{[IO.File]::GetAccessControl($request.path)}
    if($request.grant){
      $sid=[Security.Principal.SecurityIdentifier]::new($request.grant)
      $rule=if($directory){[Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','ContainerInherit, ObjectInherit','None','Allow')}else{[Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','Allow')}
      $acl.AddAccessRule($rule)
      if($directory){[IO.Directory]::SetAccessControl($request.path,$acl)}else{[IO.File]::SetAccessControl($request.path,$acl)}
      $acl=if($directory){[IO.Directory]::GetAccessControl($request.path)}else{[IO.File]::GetAccessControl($request.path)}
    }
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object {
      '{0}|{1}|{2}|{3}|{4}' -f $_.IdentityReference.Value,[int]$_.FileSystemRights,$_.AccessControlType,$_.InheritanceFlags,$_.PropagationFlags
    } | Sort-Object)
    @{protected=$acl.AreAccessRulesProtected;rules=$rules;user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value} | ConvertTo-Json -Compress
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32/WindowsPowerShell/v1.0/powershell.exe"
      ),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true }
    );
    let output = "",
      failure = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      output += chunk;
    });
    child.stderr.on("data", chunk => {
      failure += chunk;
    });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", code => {
      if (code) reject(new Error(failure));
      else {
        try {
          resolve(JSON.parse(output.replace(/^\uFEFF/, "")));
        } catch (error) {
          reject(error);
        }
      }
    });
    child.stdin.end(JSON.stringify({ path: filename, grant }), "utf8");
  });
}

it("网络共享目标在访问网络之前明确拒绝", async () => {
  await expect(
    assertLibraryVolume("\\\\migration-fixture.invalid\\share\\library")
  ).rejects.toMatchObject({ code: "invalid-path" });
});

describe.skipIf(process.platform !== "win32")("Windows实际卷和ACL契约", () => {
  it("在实际工作盘设置私有权限只改访问规则，不要求额外取得所有者权限", async () => {
    const parent = path.resolve("output/library-storage");
    await fs.mkdir(parent, { recursive: true });
    const candidate = await fs.mkdtemp(path.join(parent, "acl-drive-"));
    try {
      const before = await nativeAcl(candidate);
      await makeLibraryDirectoryPrivate(candidate);
      const after = await nativeAcl(candidate);
      expect(after.owner).toBe(before.owner);
      expect(after.protected).toBe(true);
      expect(
        after.rules.every(rule =>
          [after.user, "S-1-5-18", "S-1-5-32-544"].includes(rule.split("|")[0])
        )
      ).toBe(true);
    } finally {
      expect(path.dirname(candidate)).toBe(parent);
      expect(path.basename(candidate)).toMatch(/^acl-drive-/);
      await fs.rmdir(candidate);
    }
  });
  it("候选目录不会继承父目录的Everyone读取权限", async () => {
    await nativeAcl(root, "S-1-1-0");
    const candidate = path.join(root, "private");
    await fs.mkdir(candidate);
    expect((await nativeAcl(candidate)).rules.some(rule => rule.startsWith("S-1-1-0|"))).toBe(true);
    await assertLibraryVolume(candidate);
    await makeLibraryDirectoryPrivate(candidate);
    const secured = await nativeAcl(candidate);
    expect(secured.protected).toBe(true);
    expect(
      secured.rules.every(rule =>
        [secured.user, "S-1-5-18", "S-1-5-32-544"].includes(rule.split("|")[0])
      )
    ).toBe(true);
    expect(secured.rules.some(rule => rule.startsWith(secured.user + "|"))).toBe(true);
  });

  it("复制保留逐文件显式权限，不扩大到目标父目录的额外用户，也不改源权限或字节", async () => {
    const source = path.join(root, "source"),
      parent = path.join(root, "public-parent"),
      target = path.join(parent, "target");
    await fs.mkdir(source);
    await makeLibraryDirectoryPrivate(source);
    await fs.mkdir(parent);
    await nativeAcl(parent, "S-1-1-0");
    await fs.mkdir(target);
    const filename = "数据';$untrusted.txt";
    await fs.writeFile(path.join(source, filename), "private source bytes");
    const before = await nativeAcl(path.join(source, filename), "S-1-5-32-545");
    const tree = await collectLibraryTree(source);
    await copyLibraryTree(source, target, tree);
    expect(await fs.readFile(path.join(target, filename), "utf8")).toBe("private source bytes");
    expect(await fs.readFile(path.join(source, filename), "utf8")).toBe("private source bytes");
    const copied = await nativeAcl(path.join(target, filename));
    expect(copied.protected).toBe(true);
    expect(copied.rules).toEqual(before.rules);
    expect((await nativeAcl(path.join(source, filename))).rules).toEqual(before.rules);
  });
});

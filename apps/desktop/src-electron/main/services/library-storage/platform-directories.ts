import { spawn } from "node:child_process";
import path from "node:path";
import fs from "node:fs/promises";
import { LibraryStorageError } from "./error";
import { supportsFileMode } from "../filesystem-permissions";

const permissionsScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $persistentAcls = 0x00000008
  Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class TauLibraryVolume {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetVolumePathName(string path, StringBuilder root, uint length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetVolumeInformation(string root, StringBuilder label, uint labelLength,
    out uint serial, out uint componentLength, out uint flags, StringBuilder format, uint formatLength);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern uint GetDriveType(string root);
  public static uint Flags(string path) {
    while (!Directory.Exists(path) && !File.Exists(path)) {
      string parent = Path.GetDirectoryName(path);
      if (String.IsNullOrEmpty(parent) || parent == path) throw new IOException("Volume unavailable");
      path = parent;
    }
    var root = new StringBuilder(32768);
    if (!GetVolumePathName(path, root, (uint)root.Capacity))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    if (GetDriveType(root.ToString()) == 4) throw new IOException("Network volume unsupported");
    uint serial, componentLength, flags;
    if (!GetVolumeInformation(root.ToString(), null, 0, out serial, out componentLength, out flags, null, 0))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    return flags;
  }
}
'@
  if ($request.operation -eq 'volume') {
    $null = [TauLibraryVolume]::Flags($request.path)
  } elseif ($request.operation -eq 'private') {
    if (-not ([TauLibraryVolume]::Flags($request.path) -band $persistentAcls)) {
      [Console]::Out.Write('ok')
      exit 0
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($principal in @($sid.Value, 'S-1-5-18', 'S-1-5-32-544') | Select-Object -Unique) {
      $identity = [Security.Principal.SecurityIdentifier]::new($principal)
      $rule = [Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
      $acl.AddAccessRule($rule)
    }
    [IO.Directory]::SetAccessControl($request.path, $acl)
    $saved = [IO.Directory]::GetAccessControl($request.path)
    if (-not $saved.AreAccessRulesProtected) { throw 'Private directory ACL was not applied' }
    $allowed = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')
    foreach ($rule in $saved.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { throw 'Unexpected directory access grant' }
    }
  } elseif ($request.operation -eq 'copy') {
    function Rules($acl) {
      @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | ForEach-Object {
        '{0}|{1}|{2}|{3}|{4}' -f $_.IdentityReference.Value, [int]$_.FileSystemRights, $_.AccessControlType, $_.InheritanceFlags, $_.PropagationFlags
      } | Sort-Object) -join "\n"
    }
    foreach ($pair in $request.files) {
      if ([IO.File]::GetAttributes($pair.target) -band [IO.FileAttributes]::ReparsePoint) { throw 'Destination is a reparse point' }
      if (-not ([TauLibraryVolume]::Flags($pair.source) -band $persistentAcls) -or
          -not ([TauLibraryVolume]::Flags($pair.target) -band $persistentAcls)) { continue }
      $isDirectory = [IO.Directory]::Exists($pair.source)
      $original = if ($isDirectory) { [IO.Directory]::GetAccessControl($pair.source) } else { [IO.File]::GetAccessControl($pair.source) }
      $original.SetAccessRuleProtection($true, $true)
      $target = if ($isDirectory) { [IO.Directory]::GetAccessControl($pair.target) } else { [IO.File]::GetAccessControl($pair.target) }
      $target.SetSecurityDescriptorSddlForm($original.GetSecurityDescriptorSddlForm('Access'), 'Access')
      if ($isDirectory) { [IO.Directory]::SetAccessControl($pair.target, $target) } else { [IO.File]::SetAccessControl($pair.target, $target) }
      $saved = if ($isDirectory) { [IO.Directory]::GetAccessControl($pair.target) } else { [IO.File]::GetAccessControl($pair.target) }
      if (-not $saved.AreAccessRulesProtected -or (Rules $saved) -ne (Rules $original)) { throw 'Copied ACL verification failed' }
    }
  } else { throw 'Unknown filesystem operation' }
  [Console]::Out.Write('ok')
} catch {
  [Console]::Error.Write('Filesystem permissions could not be verified')
  exit 1
}
`;

async function windowsFilesystem(
  request:
    | { operation: "volume" | "private"; path: string }
    | { operation: "copy"; files: Array<{ source: string; target: string }> }
): Promise<void> {
  if (process.platform !== "win32") return;
  const executable = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe"
  );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      executable,
      ["-NoProfile", "-NonInteractive", "-Command", permissionsScript],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      output += chunk;
    });
    child.stderr.resume();
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", code =>
      code === 0 && output.replace(/^\uFEFF/, "").trim() === "ok"
        ? resolve()
        : reject(
            new LibraryStorageError(
              "unavailable",
              request.operation === "volume"
                ? "目标磁盘不可用或属于网络共享盘，请选择可用的本机磁盘目录"
                : "无法确认目标目录的访问权限，已保留原数据"
            )
          )
    );
    child.stdin.end(JSON.stringify(request), "utf8");
  });
}

export async function assertLibraryVolume(root: string): Promise<void> {
  if (root.startsWith("\\\\"))
    throw new LibraryStorageError("invalid-path", "数据库目录不支持网络共享盘");
  await windowsFilesystem({ operation: "volume", path: root });
}
export async function makeLibraryDirectoryPrivate(root: string): Promise<boolean> {
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new LibraryStorageError("invalid-path", "私有候选必须是普通目录");
  if (process.platform === "win32") {
    await windowsFilesystem({ operation: "private", path: root });
    return false;
  }
  const preserveModes = await supportsFileMode(root);
  if (preserveModes) await fs.chmod(root, 0o700);
  return preserveModes;
}
export async function copyLibraryPermissions(
  source: string,
  target: string,
  relatives: readonly string[]
): Promise<void> {
  if (process.platform !== "win32") return;
  // 用户路径只走标准输入，不能进入 PowerShell 源码或命令行拼接。
  const files = relatives.map(relative => ({
    source: path.join(source, relative),
    target: path.join(target, relative),
  }));
  for (let offset = 0; offset < files.length; offset += 1000)
    await windowsFilesystem({ operation: "copy", files: files.slice(offset, offset + 1000) });
}

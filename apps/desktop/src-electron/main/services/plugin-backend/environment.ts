const inheritedKeys = [
  "PATH",
  "PATHEXT",
  "COMSPEC",
  "HOME",
  "USERPROFILE",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
];

/** Windows utility processes can expose environment keys with case-sensitive lookup. */
export function backendEnvironment(): Record<string, string> {
  const windows = process.platform === "win32";
  const source = new Map(
    Object.entries(process.env).map(([key, value]) => [windows ? key.toUpperCase() : key, value])
  );
  const result: Record<string, string> = {};
  for (const key of inheritedKeys) {
    const name = !windows && key === "SYSTEMROOT" ? "SystemRoot" : key;
    const value = source.get(name);
    if (value !== undefined) result[name] = value;
  }
  return result;
}

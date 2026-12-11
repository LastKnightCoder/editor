import fs from "node:fs/promises";
import path from "node:path";
import { isAppleDoubleFile } from "../appledouble";

export async function dataEntries(directory: string): Promise<string[]> {
  const entries = await fs.readdir(directory);
  const metadata = await Promise.all(
    entries.map(name => isAppleDoubleFile(path.join(directory, name)))
  );
  return entries.filter((_, index) => !metadata[index]);
}

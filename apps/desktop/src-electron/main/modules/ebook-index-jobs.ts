import { basename } from "node:path";

const jobs = new Map<string, Map<number, AbortController>>();
const key = (database: string) => basename(database).replace(/\.db$/, "");

export function cancelEbookIndexJob(database: string, bookId: number): void {
  const entries = jobs.get(key(database));
  entries?.get(bookId)?.abort();
  entries?.delete(bookId);
  if (!entries?.size) jobs.delete(key(database));
}

export function cancelEbookIndexJobs(database: string): void {
  for (const controller of jobs.get(key(database))?.values() ?? []) controller.abort();
  jobs.delete(key(database));
}

export function registerEbookIndexJob(
  database: string,
  bookId: number,
  controller: AbortController
) {
  cancelEbookIndexJob(database, bookId);
  const entries = jobs.get(key(database)) ?? new Map<number, AbortController>();
  jobs.set(key(database), entries);
  entries.set(bookId, controller);
  return () => {
    if (jobs.get(key(database))?.get(bookId) === controller) {
      entries.delete(bookId);
      if (!entries.size) jobs.delete(key(database));
    }
  };
}

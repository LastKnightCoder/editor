/**
 * PDF 书目查询：按 DOI（Crossref）或 arXiv ID（arXiv API）拉取标题 / 作者 / 年份 / 出处，
 * 只读外部查询，不写库；结果由渲染端逐字段比对后经 pdf:patch-meta 写入。
 */

import { ipcMain } from "electron";
import log from "electron-log";

const LOOKUP_TIMEOUT_MS = 10_000;

export interface PdfBibMetadata {
  title: string | null;
  author: string | null;
  pubYear: number | null;
  venue: string | null;
  doi: string;
}

export type PdfIdentifier = { kind: "doi"; id: string } | { kind: "arxiv"; id: string };

export class PdfLookupError extends Error {
  constructor(
    readonly code: "invalid" | "not-found" | "network" | "timeout",
    message: string
  ) {
    super(message);
  }
}

const ARXIV_ID = /(\d{4}\.\d{4,5})(v\d+)?|([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i;
const BARE_ARXIV_ID = new RegExp(`^(?:${ARXIV_ID.source})$`, "i");

/** 从输入（DOI、doi.org 链接、arXiv ID / 链接、arXiv 的 10.48550 DOI）认出标识 */
export function parseIdentifier(input: string): PdfIdentifier | null {
  const text = input.trim();
  if (!text) return null;
  const arxivDoi = /10\.48550\/arxiv\.(\S+)/i.exec(text);
  if (arxivDoi) return { kind: "arxiv", id: arxivDoi[1].replace(/v\d+$/i, "") };
  if (/arxiv/i.test(text) || BARE_ARXIV_ID.test(text)) {
    const match = ARXIV_ID.exec(text.replace(/^.*arxiv(\.org\/(abs|pdf)\/|:)/i, ""));
    if (match) return { kind: "arxiv", id: match[1] ?? match[3] };
  }
  const doi = /(10\.\d{4,9}\/[^\s"<>]+)/.exec(text);
  if (doi) return { kind: "doi", id: doi[1].replace(/[.,;)\]]+$/, "") };
  return null;
}

const clean = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() || null : null;

/** Crossref /works/{doi} 的 message → 元数据 */
export function fromCrossref(message: Record<string, unknown>, doi: string): PdfBibMetadata {
  const authors = Array.isArray(message.author)
    ? (message.author as { given?: string; family?: string; name?: string }[])
        .map(a => clean(a.name) ?? clean([a.given, a.family].filter(Boolean).join(" ")))
        .filter((name): name is string => Boolean(name))
    : [];
  const pick = (key: string) => {
    const value = message[key];
    return Array.isArray(value) ? clean(value[0]) : clean(value);
  };
  const dateParts = ["published-print", "published-online", "issued", "created"]
    .map(
      key => (message[key] as { "date-parts"?: number[][] } | undefined)?.["date-parts"]?.[0]?.[0]
    )
    .find(year => typeof year === "number");
  return {
    title: pick("title"),
    author: authors.length ? authors.join(", ") : null,
    pubYear: dateParts ?? null,
    venue: pick("container-title") ?? pick("publisher"),
    doi: clean(message.DOI) ?? doi,
  };
}

const tagText = (xml: string, tag: string) => {
  const match = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? clean(decodeXml(match[1])) : null;
};
const decodeXml = (text: string) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** arXiv Atom 响应 → 元数据；没有 entry（ID 不存在）返回 null */
export function fromArxivAtom(xml: string, id: string): PdfBibMetadata | null {
  const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1];
  if (!entry || !tagText(entry, "id")) return null;
  const authors = [...entry.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g)]
    .map(m => clean(decodeXml(m[1])))
    .filter((name): name is string => Boolean(name));
  const published = tagText(entry, "published");
  const year = published ? Number.parseInt(published.slice(0, 4), 10) : NaN;
  return {
    title: tagText(entry, "title"),
    author: authors.length ? authors.join(", ") : null,
    pubYear: Number.isFinite(year) ? year : null,
    venue: tagText(entry, "arxiv:journal_ref") ?? "arXiv",
    doi: tagText(entry, "arxiv:doi") ?? `arXiv:${id}`,
  };
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

async function request(url: string, accept: string, fetchImpl: FetchLike, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetchImpl(url, { headers: { Accept: accept }, signal });
  } catch {
    if (signal.aborted) throw new PdfLookupError("timeout", "查询超时，请稍后重试或手动填写");
    throw new PdfLookupError("network", "连不上查询服务，请检查网络或手动填写");
  }
  if (response.status === 404) throw new PdfLookupError("not-found", "没有找到这条记录");
  if (!response.ok)
    throw new PdfLookupError("network", `查询服务返回错误（HTTP ${response.status}）`);
  return response;
}

export async function lookupIdentifier(
  input: string,
  options: { fetchImpl?: FetchLike; timeoutMs?: number } = {}
): Promise<PdfBibMetadata> {
  const identifier = parseIdentifier(input);
  if (!identifier) throw new PdfLookupError("invalid", "认不出这个 DOI / arXiv 编号");
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const signal = AbortSignal.timeout(options.timeoutMs ?? LOOKUP_TIMEOUT_MS);
  if (identifier.kind === "doi") {
    const response = await request(
      `https://api.crossref.org/works/${encodeURIComponent(identifier.id)}`,
      "application/json",
      fetchImpl,
      signal
    );
    const body = (await response.json().catch(() => null)) as {
      message?: Record<string, unknown>;
    } | null;
    if (!body?.message) throw new PdfLookupError("not-found", "没有找到这条记录");
    return fromCrossref(body.message, identifier.id);
  }
  const response = await request(
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(identifier.id)}`,
    "application/atom+xml",
    fetchImpl,
    signal
  );
  const result = fromArxivAtom(await response.text(), identifier.id);
  if (!result) throw new PdfLookupError("not-found", "没有找到这条记录");
  return result;
}

export default {
  init() {
    // 错误以结果返回而非抛出：ipc 抛错会把堆栈打进渲染端控制台，这里是用户可预期的失败
    ipcMain.handle("pdf:lookup-identifier", async (_event, input: unknown) => {
      try {
        return { ok: true, data: await lookupIdentifier(String(input ?? "")) } as const;
      } catch (error) {
        if (error instanceof PdfLookupError)
          return { ok: false, code: error.code, message: error.message } as const;
        log.warn("[pdf-lookup] 查询失败", error);
        return { ok: false, code: "network", message: "查询失败，请稍后重试" } as const;
      }
    });
  },
};

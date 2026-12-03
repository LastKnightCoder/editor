/**
 * 网页内 PDF 元信息与主视频播放器检测（内容脚本使用，纯 DOM 操作，零网络请求）。
 */

export interface AcademicPdfMeta {
  pdfUrl: string;
  title: string;
}

export interface PrimaryVideoSnapshot {
  present: boolean;
  currentTime: number;
  duration: number;
  paused: boolean;
}

/** 识别学术论文摘要页（arXiv / OpenReview / Nature / IEEE / ACL / bioRxiv 等）的 citation_pdf_url */
export function findAcademicPdfMeta(doc: Document = document): AcademicPdfMeta | null {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="citation_pdf_url"]');
  const raw = meta?.content?.trim();
  if (!raw) return null;
  try {
    const resolved = new URL(raw, doc.baseURI || location.href);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return null;
    const titleMeta = doc
      .querySelector<HTMLMetaElement>('meta[name="citation_title"]')
      ?.content?.trim();
    return {
      pdfUrl: resolved.toString(),
      title: titleMeta || doc.title || "",
    };
  } catch {
    return null;
  }
}

/** 查找当前网页中的主视频元素（优先正在播放或可见面积最大的 <video>） */
export function findPrimaryVideo(doc: Document = document): HTMLVideoElement | null {
  const videos = [...doc.querySelectorAll("video")];
  if (videos.length === 0) return null;
  let best: HTMLVideoElement | null = null;
  let bestScore = -1;
  for (const video of videos) {
    const rect = video.getBoundingClientRect();
    const area = Math.max(0, rect.width) * Math.max(0, rect.height);
    if (area < 1600 && video.readyState === 0) continue;
    const playingBonus = !video.paused && !video.ended ? 1_000_000_000 : 0;
    const readyBonus = video.readyState > 0 ? 10_000_000 : 0;
    const score = playingBonus + readyBonus + area;
    if (score > bestScore) {
      bestScore = score;
      best = video;
    }
  }
  return best ?? videos[0] ?? null;
}

export function getPrimaryVideoSnapshot(doc: Document = document): PrimaryVideoSnapshot {
  const video = findPrimaryVideo(doc);
  if (!video) {
    return { present: false, currentTime: 0, duration: 0, paused: true };
  }
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const currentTime =
    Number.isFinite(video.currentTime) && video.currentTime >= 0 ? video.currentTime : 0;
  return {
    present: true,
    currentTime,
    duration,
    paused: video.paused,
  };
}

/** 在当前视频页就地跳转到指定秒数 */
export function seekPrimaryVideo(doc: Document, seconds: number): boolean {
  const video = findPrimaryVideo(doc);
  if (!video || !Number.isFinite(seconds) || seconds < 0) return false;
  const duration =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  video.currentTime = Math.min(seconds, duration);
  return true;
}

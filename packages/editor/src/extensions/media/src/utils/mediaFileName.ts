export function extractMediaFileName(url: string | undefined): string {
  if (!url) return "";
  const cleaned = url.split(/[?#]/)[0] ?? "";
  const segment = cleaned.split("/").filter(Boolean).pop() ?? "";
  if (!segment) return "";
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

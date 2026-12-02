/** 日程地点：一行自由文字。以 http(s) 开头的按会议链接处理，其余交给地图搜索。 */

import { isMac } from "@/platform";
import type { MapProvider } from "./uiStore";

export const isLocationLink = (location: string) => /^https?:\/\/\S+$/i.test(location.trim());

/** 链接只显示主机名与路径，去掉协议和查询串 */
export function displayLocation(location: string) {
  const text = location.trim();
  if (!isLocationLink(text)) return text;
  try {
    const url = new URL(text);
    return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
  } catch {
    return text;
  }
}

export const MAP_PROVIDERS: readonly MapProvider[] = isMac
  ? ["apple", "amap", "baidu"]
  : ["amap", "baidu"];

export const resolveMapProvider = (provider: MapProvider | null): MapProvider =>
  provider && MAP_PROVIDERS.includes(provider) ? provider : MAP_PROVIDERS[0];

export function mapSearchUrl(provider: MapProvider, location: string) {
  const query = encodeURIComponent(location.trim());
  switch (provider) {
    case "apple":
      return `https://maps.apple.com/?q=${query}`;
    case "amap":
      return `https://uri.amap.com/search?keyword=${query}`;
    case "baidu":
      return `https://map.baidu.com/search/${query}`;
  }
}

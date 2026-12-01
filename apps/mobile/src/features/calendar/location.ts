// 日程地点：http(s) 开头按会议链接直接打开，其余交给地图搜索（iOS 系统地图，其他平台高德）。

export const isLocationLink = (location: string) => /^https?:\/\/\S+$/i.test(location.trim());

const isIOS = () =>
  /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function locationUrl(location: string) {
  const text = location.trim();
  if (isLocationLink(text)) return text;
  const query = encodeURIComponent(text);
  return isIOS()
    ? `https://maps.apple.com/?q=${query}`
    : `https://uri.amap.com/search?keyword=${query}`;
}

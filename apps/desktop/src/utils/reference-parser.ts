/**
 * 获取引用类型的中文标签
 */
export function getRefTypeLabel(type: string): string {
  switch (type) {
    case "card":
      return "卡片";
    case "article":
      return "文章";
    case "project-item":
      return "项目";
    case "diary-moment":
      return "日记";
    case "video-note-item":
      return "视频笔记";
    case "audio-note-item":
      return "音频笔记";
    case "excerpt":
      return "划线";
    case "pdf-annotation":
      return "PDF 标注";
    case "web-clip":
      return "剪藏";
    case "plugin-entity":
      return "插件内容";
    default:
      return type;
  }
}

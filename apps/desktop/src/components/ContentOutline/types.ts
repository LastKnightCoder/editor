export interface OutlineHeader {
  /** 标题锚点的 DOM id（默认解析方案用；编辑器方案仅作 React key） */
  id: string;
  level: number;
  title: string;
}

import { entryScenes } from "./scenes-entry.js";
import { sourceScenes } from "./scenes-source.js";
import { reviewScenes } from "./scenes-review.js";
import { runScenes } from "./scenes-run.js";
import { historyScenes } from "./scenes-history.js";

export const scenes = {
  ...entryScenes,
  ...sourceScenes,
  ...reviewScenes,
  ...runScenes,
  ...historyScenes,
};

export const groups = [
  { name: "入口", ids: Object.keys(entryScenes) },
  { name: "来源与连接", ids: Object.keys(sourceScenes) },
  { name: "检查与去向", ids: Object.keys(reviewScenes) },
  { name: "导入与结果", ids: Object.keys(runScenes) },
  { name: "导入记录与撤销", ids: Object.keys(historyScenes) },
];

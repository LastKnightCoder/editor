import { createJSONStorage } from "zustand/middleware";

/** 索引写入失败不能把已提交的正文修改报告为失败。 */
export function reviewIndexStorage<T>() {
  return createJSONStorage<T>(() => ({
    getItem: name => localStorage.getItem(name),
    setItem: (name, value) => {
      try {
        localStorage.setItem(name, value);
      } catch (error) {
        console.warn("[content-edit-cache] 索引持久化失败，保留当前会话状态", { name, error });
      }
    },
    removeItem: name => {
      try {
        localStorage.removeItem(name);
      } catch (error) {
        console.warn("[content-edit-cache] 索引清理失败", { name, error });
      }
    },
  }));
}

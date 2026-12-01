import { useState } from "react";
import type { AppFeedbackFilter } from "@tau/plugin-portal/contracts";
import { PageHeader } from "../../components/states";
import { FeedbackDetail } from "./FeedbackDetail";
import { FeedbackList } from "./FeedbackList";

export function FeedbackPage() {
  const [filter, setFilter] = useState<AppFeedbackFilter>({
    status: "new",
    kind: "all",
    visitorId: "",
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  return (
    <div>
      <PageHeader
        title="用户反馈"
        meta="桌面端与移动端用户提交的问题与建议；截图和日志只有管理员可见。"
      />
      <div className="flex items-start gap-6">
        <FeedbackList
          filter={filter}
          onFilterChange={setFilter}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
        <section className="min-w-0 flex-1">
          <FeedbackDetail
            id={selectedId}
            onFilterVisitor={visitorId => setFilter({ status: "all", kind: "all", visitorId })}
          />
        </section>
      </div>
    </div>
  );
}

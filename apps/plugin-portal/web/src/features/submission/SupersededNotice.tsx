import { Link } from "react-router-dom";
import type { Submission } from "../../../../contracts";
import { Notice } from "../../components/Notice";

export function SupersededNotice({
  submission,
  reviewer = false,
}: {
  submission: Submission;
  reviewer?: boolean;
}) {
  const newer = submission.supersededBy;
  return (
    <Notice tone="info" title="已被新版替代">
      {newer
        ? `v${newer.version} 已通过审核，这条提交的审核已自动结束。`
        : "新版已通过审核，这条提交的审核已自动结束。"}
      {newer && (
        <Link
          to={`/${reviewer ? "review" : "submissions"}/${encodeURIComponent(newer.submissionId)}`}
          className="text-accent-text mt-2 block hover:underline"
        >
          查看 v{newer.version} 的提交
        </Link>
      )}
    </Notice>
  );
}

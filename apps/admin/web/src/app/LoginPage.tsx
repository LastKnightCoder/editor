import { Navigate, useSearchParams } from "react-router-dom";
import { Github, ShieldCheck } from "lucide-react";
import { Button, Loading, Panel } from "@tau/ui";
import type { LoginError } from "../../../contracts";
import { errorMessage, useSession } from "../api";

const ERRORS: Record<LoginError, string> = {
  forbidden: "这个 GitHub 账号不在管理员白名单中。",
  oauth_failed: "GitHub 授权没有完成，请重新登录。",
};

export function LoginPage() {
  const session = useSession();
  const [params] = useSearchParams();
  const error = ERRORS[params.get("error") as LoginError];
  if (session.isPending) return <Loading />;
  if (session.data?.user) return <Navigate to="/" replace />;
  return (
    <main className="grid min-h-screen place-items-center px-6 py-12">
      <Panel className="flex w-full max-w-[400px] flex-col gap-5 px-8 py-9">
        <span className="bg-accent-soft text-accent-text rounded-tau-md grid size-11 place-items-center">
          <ShieldCheck size={22} strokeWidth={1.7} />
        </span>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-tau-title-lg text-ink-1 font-semibold">Tau 管理后台</h1>
          <p className="text-tau-sm text-ink-2 leading-[1.7]">
            分享运营、埋点统计与用户反馈。只有白名单中的 GitHub 账号可以登录。
          </p>
        </div>
        {error && (
          <p role="alert" className="text-tau-sm text-danger">
            {error}
          </p>
        )}
        {session.isError && (
          <p role="alert" className="text-tau-sm text-danger">
            {errorMessage(session.error)}
          </p>
        )}
        <Button
          variant="primary"
          block
          icon={Github}
          onClick={() => window.location.assign("/v1/auth/github")}
        >
          使用 GitHub 登录
        </Button>
      </Panel>
    </main>
  );
}

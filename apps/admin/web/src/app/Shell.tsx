import type { ReactNode } from "react";
import { NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import {
  BarChart3,
  CloudOff,
  Download,
  Flag,
  FolderLock,
  Gauge,
  History,
  LogOut,
  MessageSquareHeart,
  Share2,
  type LucideIcon,
} from "lucide-react";
import { useMutation } from "@tanstack/react-query";
import { IconButton, Loading, cn } from "@tau/ui";
import { logout, queryClient, SESSION_KEY, useSession } from "../api";
import { ErrorState } from "../components/states";

function Item({
  to,
  icon: Icon,
  children,
  end,
}: {
  to: string;
  icon: LucideIcon;
  children: ReactNode;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          "text-tau-body rounded-tau-sm flex items-center gap-2.5 px-2.5 py-[7px] transition-colors",
          isActive
            ? "bg-selected text-accent-text font-medium"
            : "text-ink-2 hover:bg-hover hover:text-ink-1"
        )
      }
    >
      <Icon size={16} strokeWidth={1.75} className="shrink-0" />
      {children}
    </NavLink>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-tau-micro text-ink-3 px-2.5 pb-1">{title}</p>
      {children}
    </div>
  );
}

function Sidebar({ login }: { login: string }) {
  const signOut = useMutation({
    mutationFn: logout,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: SESSION_KEY }),
  });
  return (
    <aside className="border-line-1 sticky top-0 flex h-screen w-[220px] shrink-0 flex-col gap-5 border-r px-3 py-5">
      <p className="text-tau-title text-ink-1 px-2.5 font-semibold">Tau 管理后台</p>
      <Group title="分享">
        <Item to="/share" icon={Share2} end>
          分享
        </Item>
        <Item to="/share/reports" icon={Flag}>
          举报
        </Item>
        <Item to="/share/spaces" icon={FolderLock}>
          分享空间
        </Item>
        <Item to="/share/audit" icon={History}>
          处置记录
        </Item>
        <Item to="/share/limits" icon={Gauge}>
          限流与容量
        </Item>
      </Group>
      <Group title="埋点">
        <Item to="/analytics/versions" icon={BarChart3}>
          应用版本
        </Item>
        <Item to="/analytics/downloads" icon={Download}>
          下载统计
        </Item>
      </Group>
      <Group title="反馈">
        <Item to="/feedback" icon={MessageSquareHeart}>
          用户反馈
        </Item>
      </Group>
      <div className="border-line-1 mt-auto flex items-center gap-2 border-t px-2.5 pt-3">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-tau-sm text-ink-1 truncate">@{login}</span>
          <span className="text-tau-micro text-ink-3">GitHub 登录</span>
        </span>
        <IconButton
          aria-label="退出登录"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          <LogOut size={15} />
        </IconButton>
      </div>
    </aside>
  );
}

/** 需要登录的页面：会话失效或移出白名单回到登录页 */
export function Shell() {
  const session = useSession();
  const location = useLocation();
  if (session.isPending) return <Loading />;
  if (session.isError && !session.data)
    return (
      <main className="mx-auto max-w-[640px] px-6 py-16">
        <ErrorState
          icon={CloudOff}
          title="无法连接管理后台"
          error={session.error}
          onRetry={() => void session.refetch()}
        />
      </main>
    );
  const user = session.data?.user;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return (
    <div className="flex min-h-screen">
      <Sidebar login={user.login} />
      <main className="min-w-0 flex-1 px-8 pt-7 pb-16">
        <Outlet />
      </main>
    </div>
  );
}

import { useRouteError } from "react-router-dom";
import { Bug } from "lucide-react";
import { ErrorState } from "../components/states";

export function RouteError() {
  return (
    <main className="mx-auto max-w-[640px] px-6 py-16">
      <ErrorState icon={Bug} title="页面出错了" error={useRouteError()} />
    </main>
  );
}

import { Navigate, createBrowserRouter } from "react-router-dom";
import { AnalyticsPage } from "../features/analytics/AnalyticsPage";
import { FeedbackPage } from "../features/feedback/FeedbackPage";
import { AuditPage, LimitsPage, ReportsPage, SpacesPage } from "../features/share/OtherPages";
import { SharesPage } from "../features/share/SharesPage";
import { LoginPage } from "./LoginPage";
import { RouteError } from "./RouteError";
import { Shell } from "./Shell";

export function createAdminRouter() {
  return createBrowserRouter([
    {
      errorElement: <RouteError />,
      children: [
        { path: "/login", element: <LoginPage /> },
        {
          element: <Shell />,
          children: [
            { path: "/", element: <Navigate to="/share" replace /> },
            { path: "/share", element: <SharesPage /> },
            { path: "/share/reports", element: <ReportsPage /> },
            { path: "/share/spaces", element: <SpacesPage /> },
            { path: "/share/spaces/:spaceId", element: <SpacesPage /> },
            { path: "/share/audit", element: <AuditPage /> },
            { path: "/share/limits", element: <LimitsPage /> },
            { path: "/analytics", element: <Navigate to="/analytics/versions" replace /> },
            {
              path: "/analytics/versions",
              element: <AnalyticsPage key="versions" view="versions" />,
            },
            {
              path: "/analytics/downloads",
              element: <AnalyticsPage key="downloads" view="downloads" />,
            },
            { path: "/feedback", element: <FeedbackPage /> },
          ],
        },
        { path: "*", element: <Navigate to="/" replace /> },
      ],
    },
  ]);
}

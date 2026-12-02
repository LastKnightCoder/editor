import type { ReactNode, SVGProps } from "react";

/** 页面用到的少量线性图标（Lucide 图形，ISC 许可），本应用不单独引入图标库。 */
function icon(paths: ReactNode) {
  return function Icon(props: SVGProps<SVGSVGElement>) {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        {...props}
      >
        {paths}
      </svg>
    );
  };
}

export const LinkIcon = icon(
  <>
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </>
);
export const CalendarIcon = icon(
  <>
    <path d="M8 2v4" />
    <path d="M16 2v4" />
    <rect width="18" height="18" x="3" y="4" rx="2" />
    <path d="M3 10h18" />
  </>
);
export const ClockIcon = icon(
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </>
);
export const FlagIcon = icon(
  <>
    <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
    <path d="M4 22v-7" />
  </>
);
export const PuzzleIcon = icon(
  <path d="M19.44 7.85c-.48.48-1.22.6-1.82.3a1.46 1.46 0 0 0-2.05 1.33v.02c0 .58.35 1.1.88 1.33.6.27.99.88.99 1.54V14a2 2 0 0 1-2 2h-1.63c-.66 0-1.27-.39-1.54-.99a1.46 1.46 0 0 0-1.33-.88h-.02c-.58 0-1.1.35-1.33.88-.27.6-.88.99-1.54.99H6a2 2 0 0 1-2-2v-1.63c0-.66.39-1.27.99-1.54.53-.23.88-.75.88-1.33v-.02c0-.58-.35-1.1-.88-1.33A1.68 1.68 0 0 1 4 8.61V7a2 2 0 0 1 2-2h1.61c.66 0 1.27-.39 1.54-.99.23-.53.75-.88 1.33-.88h.02c.58 0 1.1.35 1.33.88.27.6.88.99 1.54.99H15a2 2 0 0 1 2 2v.18c0 .44.28.82.68 1 .6.27 1.24.13 1.76-.33z" />
);
export const RefreshIcon = icon(
  <>
    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
    <path d="M16 16h5v5" />
  </>
);
export const LoaderIcon = icon(<path d="M21 12a9 9 0 1 1-6.22-8.56" />);
export const LinkOffIcon = icon(
  <>
    <path d="M9 17H7A5 5 0 0 1 7 7" />
    <path d="M15 7h2a5 5 0 0 1 4 8" />
    <path d="M8 12h4" />
    <path d="m2 2 20 20" />
  </>
);
export const EyeOffIcon = icon(
  <>
    <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
    <path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
    <path d="m2 2 20 20" />
  </>
);
export const ShieldAlertIcon = icon(
  <>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="M12 8v4" />
    <path d="M12 16h.01" />
  </>
);
export const CloudOffIcon = icon(
  <>
    <path d="m2 2 20 20" />
    <path d="M5.78 5.78A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.31-.2" />
    <path d="M21.53 16.53A4.5 4.5 0 0 0 17.5 10h-1.79A7.01 7.01 0 0 0 10.5 5.5" />
  </>
);
export const SunIcon = icon(
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2" />
    <path d="M12 20v2" />
    <path d="m4.93 4.93 1.41 1.41" />
    <path d="m17.66 17.66 1.41 1.41" />
    <path d="M2 12h2" />
    <path d="M20 12h2" />
    <path d="m6.34 17.66-1.41 1.41" />
    <path d="m19.07 4.93-1.41 1.41" />
  </>
);
export const MoonIcon = icon(<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />);

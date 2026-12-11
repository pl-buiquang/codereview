import type { CSSProperties, ReactNode } from "react";

/**
 * The design-system icon set — inline 16×16 stroke SVGs (1.4px, currentColor),
 * ported verbatim from `CRIcon` in the original design handoff.
 */
export type IconName =
  | "menu"
  | "keyboard"
  | "home"
  | "x"
  | "plus"
  | "min"
  | "max"
  | "expand"
  | "collapse"
  | "inbox"
  | "review"
  | "archive"
  | "repo"
  | "gear"
  | "palette"
  | "refresh"
  | "chev"
  | "check"
  | "back"
  | "ext"
  | "comment"
  | "eye"
  | "branch"
  | "commit"
  | "file"
  | "file-add"
  | "file-del"
  | "file-move"
  | "file-edit"
  | "folder"
  | "bot"
  | "person"
  | "flame"
  | "team"
  | "closed"
  | "sort"
  | "upload"
  | "send"
  | "link"
  | "search"
  | "copy"
  | "sidebar"
  | "board"
  | "code"
  | "trash"
  | "edit"
  | "terminal"
  | "pin"
  | "dot"
  | "kebab"
  | "split"
  | "unified"
  | "focus";

const STROKE: Record<Exclude<IconName, "dot" | "kebab">, ReactNode> = {
  menu: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  sidebar: (
    <>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M6 3v10" />
    </>
  ),
  board: (
    <>
      <rect x="2" y="2.5" width="3.4" height="11" rx="1" />
      <rect x="6.3" y="2.5" width="3.4" height="7.5" rx="1" />
      <rect x="10.6" y="2.5" width="3.4" height="9.5" rx="1" />
    </>
  ),
  home: (
    <>
      <path d="M2.5 7.5 8 2.8l5.5 4.7" />
      <path d="M3.8 7v6h8.4V7" />
    </>
  ),
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  plus: <path d="M8 3v10M3 8h10" />,
  min: <path d="M3 11.5h10" />,
  max: <rect x="3.5" y="3.5" width="9" height="9" rx="1" />,
  expand: <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />,
  collapse: <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5 14 2M6.5 9.5 2 14" />,
  inbox: (
    <>
      <path d="M2.5 9.5h3.2l1 1.8h2.6l1-1.8h3.2" />
      <path d="M3.6 3.5h8.8l1.1 6v3h-11v-3z" />
    </>
  ),
  review: (
    <>
      <path d="M3.5 2.5h9v11h-9z" />
      <path d="m5.8 8.2 1.5 1.5 3-3.4" />
    </>
  ),
  archive: (
    <>
      <rect x="2.5" y="3" width="11" height="3" rx="0.8" />
      <path d="M3.5 6v7h9V6M6.5 8.5h3" />
    </>
  ),
  repo: (
    <>
      <path d="M4.5 2.5h8v11h-8a1.5 1.5 0 0 1-1.5-1.5V4a1.5 1.5 0 0 1 1.5-1.5Z" />
      <path d="M3 10.5h9.5" />
    </>
  ),
  gear: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M6.65 2.98 6.95 1.38h2.1l.3 1.6 1.25.52 1.34-.92 1.48 1.48-.92 1.34.52 1.25 1.6.3v2.1l-1.6.3-.52 1.25.92 1.34-1.48 1.48-1.34-.92-1.25.52-.3 1.6h-2.1l-.3-1.6-1.25-.52-1.34.92-1.48-1.48.92-1.34-.52-1.25-1.6-.3v-2.1l1.6-.3.52-1.25-.92-1.34 1.48-1.48 1.34.92z" />
    </>
  ),
  palette: (
    <>
      <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6c.9 0 1.3-.6 1.3-1.2 0-.9-.8-1.1-.8-1.9 0-.6.5-1 1.1-1H11a2.8 2.8 0 0 0 2.8-2.8C13.8 4.3 11.2 2.2 8 2.2Z" />
      <circle cx="5.2" cy="7.2" r=".7" />
      <circle cx="7.6" cy="4.9" r=".7" />
      <circle cx="10.4" cy="5.8" r=".7" />
    </>
  ),
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.8v2.8h-2.8" />
    </>
  ),
  chev: <path d="m4.5 6.5 3.5 3.5L11.5 6.5" />,
  split: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M8 3v10" />
    </>
  ),
  unified: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M5 6.5h6M5 9.5h6" />
    </>
  ),
  focus: (
    <>
      <circle cx="8" cy="8" r="2" />
      <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
    </>
  ),
  check: <path d="m3.5 8.5 3 3 6-6.5" />,
  back: <path d="M9.5 3.5 5 8l4.5 4.5" />,
  ext: (
    <>
      <path d="M6.5 3.5h-3v9h9v-3" />
      <path d="M9 2.5h4.5V7M13 3 7.5 8.5" />
    </>
  ),
  comment: <path d="M2.5 3.5h11v7h-6L4 13v-2.5H2.5z" />,
  eye: (
    <>
      <path d="M1.8 8S4 4.2 8 4.2 14.2 8 14.2 8 12 11.8 8 11.8 1.8 8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </>
  ),
  commit: (
    <>
      <circle cx="8" cy="8" r="2.4" />
      <path d="M1.5 8h4.1M10.4 8h4.1" />
    </>
  ),
  branch: (
    <>
      <circle cx="4.5" cy="3.8" r="1.5" />
      <circle cx="4.5" cy="12.2" r="1.5" />
      <circle cx="11.5" cy="6" r="1.5" />
      <path d="M4.5 5.3v5.4M11.5 7.5c0 2.5-4 2-6.4 2.6" />
    </>
  ),
  file: (
    <>
      <path d="M4 1.8h5.5L12 4.3v9.9H4z" />
      <path d="M9.2 2v2.6H12" />
    </>
  ),
  "file-add": (
    <>
      <path d="M4 1.8h5.5L12 4.3v9.9H4z" />
      <path d="M9.2 2v2.6H12" />
      <path d="M8 7.2v4.4M5.8 9.4h4.4" />
    </>
  ),
  "file-del": (
    <>
      <path d="M4 1.8h5.5L12 4.3v9.9H4z" />
      <path d="M9.2 2v2.6H12" />
      <path d="M5.8 9.4h4.4" />
    </>
  ),
  "file-move": (
    <>
      <path d="M4 1.8h5.5L12 4.3v9.9H4z" />
      <path d="M9.2 2v2.6H12" />
      <path d="M5.6 9.4h4.2M8.4 7.6l1.6 1.8-1.6 1.8" />
    </>
  ),
  "file-edit": (
    <>
      <path d="M4 1.8h5.5L12 4.3v9.9H4z" />
      <path d="M9.2 2v2.6H12" />
      <path d="M9.6 7.4 11 8.8 7.6 12.2H6.2v-1.4z" />
    </>
  ),
  folder: <path d="M1.8 3.5h4.4l1.2 1.6h6.8v7.4H1.8z" />,
  bot: (
    <>
      <rect x="3" y="5" width="10" height="7.5" rx="1.5" />
      <path d="M8 2.5V5M6 8.2h.01M10 8.2h.01" />
    </>
  ),
  person: (
    <>
      <circle cx="8" cy="5.2" r="2.6" />
      <path d="M2.8 13.6a5.3 5.3 0 0 1 10.4 0" />
    </>
  ),
  flame: (
    <path d="M8 1.8C9 4 12 5.5 12 9a4 4 0 0 1-8 0c0-1.5.6-2.5 1.4-3.6C5.8 6.6 7 7 7 7c-.4-2 .2-3.8 1-5.2Z" />
  ),
  team: (
    <>
      <circle cx="5.5" cy="5.5" r="2" />
      <circle cx="10.8" cy="6.2" r="1.6" />
      <path d="M1.8 12.8a4 4 0 0 1 7.4 0M9.8 12.8a3.4 3.4 0 0 1 4.4-2.4" />
    </>
  ),
  closed: (
    <>
      <circle cx="8" cy="8" r="5.7" />
      <path d="m5.6 8.3 1.7 1.7 3.2-3.6" />
    </>
  ),
  sort: <path d="M4.5 3v10M4.5 13 2.5 11M4.5 13l2-2M11.5 13V3M11.5 3l-2 2M11.5 3l2 2" />,
  upload: <path d="M8 10V3M8 3 5.5 5.5M8 3l2.5 2.5M3 12.5h10" />,
  send: (
    <>
      <path className="icon-fill" d="M13.8 2.2 2.2 6.9l4.6 2.3 2.3 4.6Z" />
      <path d="m6.8 9.2 7-7" />
    </>
  ),
  link: <path d="M6 4.5H5a3.5 3.5 0 0 0 0 7h1m4-7h1a3.5 3.5 0 0 1 0 7h-1M5.5 8h5" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="m10 10 3.5 3.5" />
    </>
  ),
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
      <path d="M10.5 5.5V3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
    </>
  ),
  code: <path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5" />,
  trash: (
    <>
      <path d="M3 4.5h10M6.5 4.5V3a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1.5" />
      <path d="M4.2 4.5 5 13.5h6l.8-9" />
      <path d="M6.5 7.2v4M9.5 7.2v4" />
    </>
  ),
  edit: (
    <>
      <path d="M10.5 2.5 13.5 5.5 5.5 13.5H2.5V10.5Z" />
      <path d="M9 4 11 6" />
    </>
  ),
  pin: <path d="M9.8 2.2 13.8 6.2l-1.6.6-2.4 2.4.4 2.6-.9.9-3.1-3.1-3.6 3.6M6 5.6l.9-.9 2.6.4 2.4-2.4" />,
  keyboard: (
    <>
      <rect x="1.5" y="4" width="13" height="8" rx="1.2" />
      <path d="M4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M4.5 9.5h7" />
    </>
  ),
  terminal: (
    <>
      <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.2" />
      <path d="m4.5 6.2 2 1.8-2 1.8M8 10h3.5" />
    </>
  ),
};

export function Icon({
  name,
  size = 14,
  className,
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    className,
    style: { flex: "none", ...style } as CSSProperties,
    "aria-hidden": true,
  };
  if (name === "dot") {
    return (
      <svg {...common} fill="currentColor">
        <circle cx="8" cy="8" r="3" />
      </svg>
    );
  }
  if (name === "kebab") {
    return (
      <svg {...common} fill="currentColor">
        <circle cx="8" cy="3.5" r="1.4" />
        <circle cx="8" cy="8" r="1.4" />
        <circle cx="8" cy="12.5" r="1.4" />
      </svg>
    );
  }
  return (
    <svg
      {...common}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {STROKE[name]}
    </svg>
  );
}

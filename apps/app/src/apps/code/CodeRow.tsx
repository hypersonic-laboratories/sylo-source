/** A session's one-line row is a wide window's (./CodeRow.web.tsx): a phone draws ./SessionRow.tsx, two lines with a swipe. */
import type { MenuItem } from "./CodeSidebarParts";
import type { Host, Session } from "./model";

export interface CodeRowProps {
  session: Session;
  host: Host | undefined;
  off: boolean;
  away: boolean;
  selected: boolean;
  now: number;
  seenAt: number | undefined;
  name: string;
  menu: readonly MenuItem[];
  menuOpen: boolean;
  onMenuOpen: (open: boolean) => void;
  onOpen: () => void;
}

export function CodeRow(_props: CodeRowProps) {
  return null;
}

export function ProjectRow(_props: { name: string; open: boolean; onToggle: () => void }) {
  return null;
}

import type { RowFrame } from "@/features/sidechats/menu-place";
import type { Host, Session } from "./model";

export type RowProps = {
  session: Session;
  host: Host | undefined;
  off: boolean;
  away: boolean;
  selected: boolean;
  now: number;
  seenAt: number | undefined;
  name: string;
  menuOpen: boolean;
  onOpen: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onHold: (row: RowFrame) => void;
};

/**
 * Whether a row says what it said: the data it draws, not the handlers. The list builds its handlers in each of its own draws, over the same session and key, so
 * they cannot differ while these do not. Opening a session moves one row's `selected` and its neighbour's: the others, a screenful or hundreds, draw nothing.
 */
export const sameRow = (a: RowProps, b: RowProps): boolean =>
  a.session === b.session &&
  a.host === b.host &&
  a.off === b.off &&
  a.away === b.away &&
  a.selected === b.selected &&
  a.now === b.now &&
  a.seenAt === b.seenAt &&
  a.name === b.name &&
  a.menuOpen === b.menuOpen;

import { useCallback, useState } from "react";
import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CARD_W } from "@/features/sidechats/menu-place";
import type { Frame } from "./CodeHeader";
import { leaveSession } from "./CodeSidebarColumn";
import { sessionAct } from "./existing";
import { harnessOf } from "./harness";
import { cleanName, setName, useMarks } from "./marks";
import { type Session, needsYou as waitsOnYou } from "./model";
import { useMoveSheet } from "./moveSheet";
import { type Hang, SessionMenu } from "./SessionMenu";
import { useCode } from "./store";

/** The gap between the pill and the card hung under it. */
const BELOW = 6;

export function useSessionMenu(
  session: Session | undefined,
  computer: string,
  rows: {
    readonly onSettings?: (() => void) | undefined;
    readonly onTasks?: (() => void) | undefined;
    /** Rename edits the name where it stands (a wide window's toolbar) rather than in a dialog. */
    readonly onRenameHere?: (() => void) | undefined;
  } = {},
) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [frame, setFrame] = useState<Frame | null>(null);
  const show = useCallback((where: Frame) => setFrame(where), []);
  const close = useCallback(() => setFrame(null), []);
  const key = session?.key;
  const own = useMarks((s) => (key === undefined ? undefined : s.marks[key]?.name));
  const archived = useMarks((s) => (key === undefined ? false : s.marks[key]?.archived !== undefined));
  const moves = useCode((s) => s.source?.takesMove?.() === true);
  if (!session) return { open: show, menu: null };
  const act = sessionAct(session, { moves });
  const move = () => useMoveSheet.getState().show(session.key);
  // the card's end is the pill's, kept inside the window; under a name at a toolbar's start (the window's first half) it opens from the name's start instead
  const fromStart = frame !== null && frame.x + frame.width / 2 < width / 2 && frame.x + CARD_W + 8 <= width;
  const hang: Hang | null = frame
    ? {
        top: frame.y + frame.height + BELOW,
        end: Math.min(Math.max(width - (frame.x + frame.width), insets.right + 8), Math.max(width - CARD_W - insets.left - 8, 0)),
        ...(fromStart ? { start: Math.max(frame.x, insets.left + 8) } : {}),
      }
    : null;
  const menu = (
    <SessionMenu
      hang={hang}
      name={own ?? session.title}
      needsYou={waitsOnYou(session.state)}
      archived={archived}
      program={harnessOf(session.harness).label}
      computer={computer}
      {...(act === "move" ? { onMove: move } : {})}
      {...(rows.onSettings ? { onSettings: rows.onSettings } : {})}
      {...(rows.onTasks ? { onTasks: rows.onTasks } : {})}
      {...(rows.onRenameHere ? { onRenameHere: rows.onRenameHere } : {})}
      onRename={(typed) => setName(session.key, cleanName(typed) === session.title ? undefined : typed)}
      onArchive={() => leaveSession(session, "archive")}
      onUnarchive={() => useMarks.getState().unarchive(session.key)}
      onDelete={() => leaveSession(session, "remove")}
      onClose={close}
    />
  );
  return { open: show, menu };
}

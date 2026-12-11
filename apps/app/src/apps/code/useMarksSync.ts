/** Starts the marks sync (./marksSync.ts) on the signed-in chat for as long as Remote is on, naming each session's computer from the sessions Remote lists. */
import { useEffect } from "react";
import { useSession } from "@/session/session";
import { sessionList, sessionsOf, useSessions } from "./data/sessions";

import { settleNames } from "./marks";
import { type MarksChat, syncMarks } from "./marksSync";
import { type ReadChat, syncRead } from "./readSync";
import { listNames, useCode } from "./store";

export function useMarksSync(on: boolean): void {
  const chat = useSession((s) => s.chat);
  useEffect(() => {
    if (!on || chat === undefined) return;
    const sync = syncMarks(chat as unknown as MarksChat, (key) => sessionList().find((s) => s.key === key)?.hostId);
    const read = syncRead(chat as unknown as ReadChat, (key) => sessionList().find((s) => s.key === key)?.hostId);
    // a session that is listed after its change was made: the change goes then; and a name the computer now lists the session by is the computer's from then on
    const off = useSessions.subscribe((state, before) => {
      if (state.byKey === before.byKey) return;
      sync.flush();
      read.flush();
      const snap = useCode.getState().snapshot;
      settleNames(sessionsOf(state).filter((s) => listNames(snap, s)));
    });
    return () => {
      off();
      sync.stop();
      read.stop();
    };
  }, [on, chat]);
}

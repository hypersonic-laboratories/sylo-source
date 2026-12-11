/**
 * A session's background tasks for its header (./TasksSheet.tsx): what the host names of them, kept fresh while the session is on screen. The data plane's stream
 * state carries them where the host puts them there (`StreamState.tasks`); until it does, the host names them at every read of the session (client protocol, rule 844),
 * so the first read is the session's newest page (it gives the cursor) and each read after it asks only for what came past the cursor, which is nothing in the
 * usual case and costs the host one small answer.
 *
 * The thread being on screen (`live` and `focused`) is the only reason to read: a session not shown, or a screen over it, reads nothing.
 * The pace is RS's: every 4 s while a task is running or the sheet is open, every 20 s otherwise, never while the app is in the background, and again at once on
 * coming back. A read that fails leaves the list as it was.
 */
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import type { Session } from "./model";
import type { CodeSource, CodeTask } from "./source";
import { startTasksPoll } from "./tasks";

const NONE: readonly CodeTask[] = [];

export function useSessionTasks(
  source: CodeSource | undefined,
  session: Session | undefined,
  streamTasks: readonly CodeTask[] | undefined,
  open: boolean,
  live = true,
  focused = true,
): readonly CodeTask[] {
  const [read, setRead] = useState<{ key: string | undefined; tasks: readonly CodeTask[] }>({ key: undefined, tasks: NONE });
  const key = session?.key;
  const openRef = useRef(open);
  openRef.current = open;
  const streamed = streamTasks !== undefined;

  useEffect(() => {
    if (!live || !focused || streamed || source === undefined || session === undefined || key === undefined) return;
    return startTasksPoll({
      source,
      session,
      open: () => openRef.current,
      onTasks: (tasks) => setRead({ key, tasks }),
      appState: AppState,
    });
  }, [source, key, streamed, live, focused]);

  if (streamTasks !== undefined) return streamTasks;
  return read.key === key ? read.tasks : NONE;
}

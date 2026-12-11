/** Where a session's stream is. A session is its id: the id the app made or the computer's list names, which is the key of its row. */
import type { Session } from "../model";
import type { WatchKey } from "./wire";

type Named = Pick<Session, "session" | "key" | "hostId">;

export const watchOf = (session: Named): WatchKey => ({ hostId: session.hostId, session: session.session ?? session.key });

/** The row of a computer's list that a stream's session id is: a send by a stream's key goes to that row. */
export function rowOfWatched<T extends Named>(rows: readonly T[], hostId: string, id: string): T | undefined {
  return rows.find((row) => row.hostId === hostId && (row.session === id || row.key === id));
}

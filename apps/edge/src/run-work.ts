// The work a background run keeps its documents, pictures, clips and files under, as one object. The documents, pictures and files desks each ask what the work
// is (its key, whether it is the person's own, which thread it is in, whether outside words are in view), and the Hub app whose call started the run, when one did,
// is whose everything the run makes is in the Drive's bar (the apps spec, rule 18; `hubAppOf` reads it from the run's source). Built once for a run and
// handed to every desk, so a desk cannot be given the work without the app, and a kind of storage added later cannot be left to the person by one that forgot to
// ask. A clip is kept through the files desk, which is handed this same work, so it is the app's by the same object.
//
// The same object carries what the run pays with: `books`, the account's guards for the run (`AccountSpend.booker`), made from the same app and the run's id. Every paid
// layer a task reaches (its model, its searches, its pictures and clips, its connectors) takes its guard from the work, so a booking is the app's Sparks as well as the person's,
// and the run's own row (`AccountSpend.record` owns it by the guard's run): there is no layer that has to remember either, and the one that forgets cannot get a guard without them.
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { Booker } from "./account-spend.ts";
import type { ArtifactWork } from "./artifacts.ts";
import type { BoxHolders } from "./box/life.ts";
import type { FilesWork } from "./files/files-desk.ts";
import { hubAppOf } from "./hub-apps/caps.ts";
import type { PersonGuard, RunGuard } from "./model/spend.ts";

/**
 * What one run is, to every desk that keeps what it makes and every layer that pays for what it does: the document work, the files work and the run's guards,
 * the same object. Its `app` is the Hub app the run came from, the one its keeping and its books name.
 */
export type RunWork = ArtifactWork & FilesWork & { readonly books: Booker };

/** What a run says of itself that its source does not. */
export interface RunWorkHost {
  /** The thread the run was started in, if any. */
  readonly thread: () => string | undefined;
  /** Whether the run is the person's own work: only that work reads documents and files it did not make. */
  readonly owners: () => boolean;
  /** Whether outside words are in view of the run now. */
  readonly outside: () => boolean;
  /** The account's guards for work of `app` (none, the person's own) that the task `runId` does: `AccountSpend.booker`, whose guards carry the task, so every booking is its own. */
  readonly books: (app: string | undefined, runId: string) => Booker;
}

/**
 * The work of the run `runId`, whose source is `source`: its key, and, when a Hub app's call started it (its source names the app, `a-` and its id), that app,
 * read once, and the guards the run books under, made from it. An id the Hub never gives an app names none. A run never reads what the person attached to
 * their messages, so it has no `attached`.
 */
export function runWork(runId: string, source: WorkSource | undefined, host: RunWorkHost): RunWork {
  const app = hubAppOf(source);
  return {
    key: `run:${runId}`,
    runId,
    ...(app === undefined ? {} : { app }),
    thread: host.thread,
    owners: host.owners,
    outside: host.outside,
    books: host.books(app, runId),
  };
}

/** What books the cloud box's seconds (`bookBox`): the guard of a Hub app's work, of a browser task's, and the person's own (a view of a box nothing else holds, and any hold that is no task's). */
export interface BoxBooks {
  readonly app: (app: string) => RunGuard;
  readonly task: (runId: string) => RunGuard;
  readonly own: PersonGuard;
}

/**
 * Books `usd` of the cloud box's running seconds as the work of whoever the box is up for: every holder alike, each owned by the Hub app whose work it is or by the person, and
 * the seconds shared evenly among those that held it in the span the dollars are of. The holders are the box's own record of them (`BoxLife`): the browser tasks (always the
 * person's, and one holder together: a Hub app's share does not move for how many tasks browse), each coding run, computer call and job, and each read and the tail a hold left, until its
 * own end, so nothing else is asked and a restart changes nothing. The browser's share is split evenly among the tasks the record names as holding it, each booked through its own guard,
 * so it is on that task's row and no other (the record names them as of the span, never as of the booking). With no holder (a view of a box nothing else holds), and for a browser
 * hold no task has claimed, the person's own guard books it. An owner is the app, not the run, for a read's tail and a job, which outlast the run that made them.
 */
export function bookBox(usd: number, holders: BoxHolders, books: BoxBooks): void {
  if (holders.length === 0) {
    books.own.record(usd, 0);
    return;
  }
  const share = usd / holders.length;
  for (const holder of holders) {
    const tasks = holder.kind === "browser" ? (holder.tasks ?? []) : [];
    if (tasks.length > 0) {
      for (const runId of tasks) {
        books.task(runId).record(share / tasks.length, 0);
      }
    } else {
      (holder.app === undefined ? books.own : books.app(holder.app)).record(share, 0);
    }
  }
}

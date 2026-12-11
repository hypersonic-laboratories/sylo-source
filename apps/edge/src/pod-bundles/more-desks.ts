// The person's side of the app API's task, chat, journal, Mepedia and Drive methods (`calls-more.ts` holds the checks): each is built over the desk the person's own work uses, with
// what only the object knows handed in. A task starts as work of the app, so the run code treats it as started from outside and books its Sparks and Drive bytes to the app.
import type { JournalBook } from "@sylo/cli/context";
import type { Runs } from "@sylo/loop/runs";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import type { FilesDesk } from "../files/files-desk.ts";
import { hubAppOf } from "../hub-apps/caps.ts";
import type { AppCallsHost } from "./calls.ts";
import type { AppTaskState } from "./calls-more.ts";

export interface MoreDeps {
  readonly runs: Pick<Runs<never>, "conversation">;
  readonly storedRun: (id: string) => Promise<{ readonly source?: WorkSource | undefined } | undefined>;
  /** The journal as an app reads it: under the person's sensitive floor and left-out topics, with nothing marked as read; throws where there is none. */
  readonly journal: () => JournalBook;
  readonly writeJournal: (source: WorkSource, words: { readonly ask: string; readonly done: string }) => Promise<"written" | "full" | "unavailable">;
  readonly pages: {
    list(page: { readonly limit: number }): Promise<readonly { readonly address: string; readonly title: string; readonly at: number }[]>;
    get(which: {
      readonly address: string;
    }): Promise<{ readonly address: string; readonly title: string; readonly at: number; readonly article: string } | undefined>;
  };
  readonly files: Pick<FilesDesk, "filesForDrive"> | undefined;
  readonly post: (words: string) => Promise<boolean>;
}

const sourceOf = (record: string, action: string): WorkSource => ({ app: record as `a-${string}`, by: "app", action });

export function appMoreOf(deps: MoreDeps): NonNullable<AppCallsHost["more"]> {
  const { files } = deps;
  const conversation = (record: string, action: string) => deps.runs.conversation({ source: () => sourceOf(record, action) });
  return {
    tasks: {
      start: async (app, title, brief, signal) => (await conversation(`a-${app}`, "task").start({ title, brief }, signal, sourceOf(`a-${app}`, "task"))).id,
      status: async (app, id): Promise<AppTaskState | undefined> => {
        // Only a task this app started: any other id is told as one that is not there.
        const stored = await deps.storedRun(id);
        if (stored === undefined || hubAppOf(stored.source) !== app) {
          return undefined;
        }
        const [view] = await conversation(`a-${app}`, "task").peek(id, AbortSignal.timeout(10_000));
        return view === undefined ? undefined : { state: view.status, title: view.title, ...(view.endedAt === undefined ? {} : { endedAt: view.endedAt }) };
      },
    },
    chat: { post: deps.post },
    journal: {
      list: async (range, signal) => (await deps.journal().list({ ...range, skip: 0 }, signal)).items,
      write: async (record, words) => {
        const written = await deps.writeJournal(sourceOf(record, "journal"), words);
        return written === "written" ? "done" : written;
      },
    },
    mepedia: {
      list: async (limit) => (await deps.pages.list({ limit })).map((page) => ({ address: page.address, title: page.title, at: page.at })),
      get: async (address) => {
        const page = await deps.pages.get({ address });
        return page === undefined ? undefined : { address: page.address, title: page.title, at: page.at, article: page.article };
      },
    },
    ...(files === undefined ? {} : { drive: { files: (record: string) => files.filesForDrive(record) } }),
  };
}

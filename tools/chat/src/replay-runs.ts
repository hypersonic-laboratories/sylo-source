// A replay of the thread reads what each run that wrote in it did (`run_detail`, client protocol rule 322): a connection that holds no run ignores a run's end in the sync (rule 154),
// and the sync never sends steps, so the runs are the ones the thread's own messages name.
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";

/** The most runs a replay reads: the newest to have written in the thread. */
const MOST_RUNS = 20;

/** The runs a replay saw write, and the reads of what each did, until every one is answered. */
export class EndedRunReads {
  readonly #runs = new Set<string>();
  #asked: Set<string> | undefined;

  /** Notes the runs that wrote and the answers to the reads made. */
  heard(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "message" && event.message.from === "sylo" && event.message.runId !== undefined) {
        // Newest last, so a run that writes again moves to the end.
        this.#runs.delete(event.message.runId);
        this.#runs.add(event.message.runId);
      } else if (event.kind === "run_detail" || event.kind === "journal_result") {
        this.#asked?.delete(event.opId);
      }
    }
  }

  /** Asks once, after the sync, for what each run did; false while a read is still out. */
  settled(session: ChatSession, apply: (step: Step) => void): boolean {
    if (this.#asked === undefined) {
      const asked = new Set<string>();
      this.#asked = asked;
      for (const runId of session.takesJournal ? [...this.#runs].slice(-MOST_RUNS) : []) {
        const opId = crypto.randomUUID();
        asked.add(opId);
        apply(session.readRunDetail(opId, runId));
      }
    }
    return this.#asked.size === 0;
  }
}

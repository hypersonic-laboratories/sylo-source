// The tasks that opened a sign-in request, and what names the person's account in their words (the sign-in re-spec, section D): `Runs` asks `ids(runId)` where a
// task's words leave the run (`accountIds`) and says each value it returns as "your account" (`withoutAccount`, packages/loop/src/account-ids.ts). A task that
// opened no sign-in request gets none (undefined), so a person asking for their own details off a page still gets them. The values are the ones the person keeps already:
// Personal Info's own emails, numbers and names, the name they gave their Sylo (`personName`: no Personal Info detail holds it) and their connected mailboxes' addresses.
// Nothing here stores a value or logs one; the only thing kept is which runs opened a request, or (where the mode's `plainSignIns` says so) asked in their own words to sign in.

import { asksToSignIn, personalId, personNameId } from "@sylo/loop/account-ids";
import type { Detail } from "@sylo/protocol/client/details";

/** The kv key of the runs that opened a sign-in request, the newest last: a restart or an eviction keeps the mark, as the task goes on. */
export const SIGNED_IN_RUNS_KEY = "signins.runs";
/**
 * The kv key of the runs marked by their own words (the mode's `plainSignIns`), kept apart from the runs above: a lab task whose words only ask to sign in never pushes
 * out the mark of a run that opened a real sign-in request.
 */
export const WORDED_RUNS_KEY = "signins.worded";
/** The most runs kept in each list: a task that ended long ago has no more words to leave. */
const KEPT_RUNS = 40;

function kept(host: SignedInHost, key: string): string[] {
  const value = host.kv.get(key);
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(-KEPT_RUNS) : [];
}

/** What the runs' mark and its values are read and kept through. */
export interface SignedInHost {
  /** The first name the person gave their Sylo (`SyloProfile.personName`): the name a task is told to call them, kept in no Personal Info detail. None before they gave one. */
  personName?(): string | undefined;
  /** Whether a task the person's words ask to sign in is marked from its first word (the mode's `plainSignIns`, lab's), not only once a sign-in request opened. */
  byWords?(): boolean;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** The person's details as they are in memory now; none while they cannot be read. */
  details(): readonly Detail[] | undefined;
  /** The addresses of the mail accounts connected, when they can be read without asking a device. */
  mailboxes(): readonly string[];
}

/** The detail types that name the person to a site: what a login shows of them. */
const NAMING = ["email", "phone", "name"] as const;

export class SignedInRuns {
  readonly #host: SignedInHost;
  #runs: string[];
  #worded: string[];

  constructor(host: SignedInHost) {
    this.#host = host;
    this.#runs = kept(host, SIGNED_IN_RUNS_KEY);
    this.#worded = kept(host, WORDED_RUNS_KEY);
  }

  /** A sign-in request opened for the task: its words leave the run without the account from now. */
  opened(runId: string): void {
    if (this.#runs.includes(runId)) {
      return;
    }
    this.#runs = [...this.#runs, runId].slice(-KEPT_RUNS);
    this.#host.kv.put(SIGNED_IN_RUNS_KEY, this.#runs);
  }

  /** Whether the task opened a sign-in request. */
  has(runId: string): boolean {
    return this.#runs.includes(runId);
  }

  /** A task's own words asked to sign in (where the mode says so): marked like an opened request, in a list of its own. */
  #markWorded(runId: string): void {
    if (!this.#worded.includes(runId)) {
      this.#worded = [...this.#worded, runId].slice(-KEPT_RUNS);
      this.#host.kv.put(WORDED_RUNS_KEY, this.#worded);
    }
  }

  /**
   * What names the person's account in the task's words (possibly none), or undefined for a task that opened no sign-in request: that mark is what turns the mask on.
   * `words` are the task's own (its title, its brief, what it started with): where the mode says so, words that ask to sign in mark the task too, as a task
   * that signed in with the Chrome's own session opens no request and would otherwise name the person freely. Marking more only masks more, so no word needs to be
   * the person's own.
   */
  ids(runId: string, words: readonly string[] = []): readonly string[] | undefined {
    if (!this.has(runId)) {
      if (this.#host.byWords?.() !== true) {
        return undefined;
      }
      if (!this.#worded.includes(runId)) {
        if (!asksToSignIn(words)) {
          return undefined;
        }
        this.#markWorded(runId);
      }
    }
    const own = (this.#host.details() ?? [])
      .filter((detail) => detail.for === undefined && (NAMING as readonly string[]).includes(detail.type))
      .map((detail) => personalId(detail.value));
    return [...own, personNameId(this.#host.personName?.() ?? ""), ...this.#host.mailboxes().map(personalId)].filter((value) => value.trim() !== "");
  }
}

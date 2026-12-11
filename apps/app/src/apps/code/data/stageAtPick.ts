/**
 * Files handed to the computer as they are picked (capability `remote_attach_stage`), so a send's files are already there at the tap. Which kept attachment is
 * staged for which session, so that a chip removed is dropped there, a chip the session was sent with is not, and a chip left for another session moves with it.
 */

/** The session a file was staged for: where it must be dropped from, and what tells a chip that moved to another one. */
export type Staged = { readonly host: string; readonly session: string };

export type StageOps = {
  stage(at: Staged, attach: string): void;
  drop(at: Staged, attach: string): void;
};

export class StagedAtPick {
  readonly #held = new Map<string, Staged>();
  readonly #spent = new Set<string>();
  readonly #late = new Set<string>();
  readonly #ops: StageOps;

  constructor(ops: StageOps) {
    this.#ops = ops;
  }

  /** The kept attachments the composer shows now, ready, for `session`. */
  sync(ready: readonly string[], session: Staged | undefined): void {
    const now = new Set(ready);
    for (const [attach, was] of [...this.#held]) {
      if (now.has(attach) && was.host === session?.host && was.session === session.session) continue;
      this.#held.delete(attach);
      // a chip that left with a send is the send's: its parts are used there, and dropping them now would race it
      if (!this.#spent.delete(attach)) this.#ops.drop(was, attach);
    }
    if (session === undefined) return;
    for (const attach of ready) {
      if (this.#held.has(attach)) continue;
      this.#held.set(attach, session);
      this.#ops.stage(session, attach);
    }
  }

  /** These chips are going out with a send. */
  spend(attached: readonly string[]): void {
    for (const attach of attached) if (this.#held.has(attach)) this.#spent.add(attach);
  }

  /** A picture of a send that came up after the tap: staged for the session the send names, once, and never dropped (it is the send's). */
  late(session: Staged, attach: string): void {
    if (this.#held.has(attach) || this.#late.has(attach)) return;
    this.#late.add(attach);
    this.#ops.stage(session, attach);
  }

  /** The composer is gone: what was staged and not sent is let go. */
  release(): void {
    this.sync([], undefined);
  }
}

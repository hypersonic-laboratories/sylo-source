// Which replies of Sylo's the memory sweep (the model that files notes) never reads, for an account in lab (docs/architecture/loop-history.md): one written
// before a fact turned sensitive (at or below the history floor), and one written by work that read or wrote sensitive information, or private data
// (Personal Info, the Vault, their mail), or was shown a reply that held some.

import type { OutsideStorage } from "./outside-met.ts";

const PRIVATE_WORK_KEY = "history.private-work";
/** The work that was only shown a reply of private work (one hop): its own reply stays out of summaries and the sweep, but marks no later turn. */
export const SHOWN_PRIVATE_WORK_KEY = "history.shown-private-work";
/** The most works kept, the newest: the work that is going or has just ended. What a work wrote carries its own mark (`Sylo.#markNote`), so a work forgotten here lets nothing through. */
const MOST_PRIVATE_WORK = 1000;

/**
 * The turns and tasks that read the person's private data (Personal Info, the Vault, their mail) or were shown a reply that held some, in one kv key.
 * It is what a message of the work is marked from when it is committed, and what keeps the work's own results and compaction private, so it is persisted at
 * the moment of the read: a restart of the object in the middle of a work never makes that work look clean. It is bounded, and is not what protects a message
 * that is already written: that mark is on the message.
 */
export class PrivateWork {
  readonly #kv: OutsideStorage;
  readonly #key: string;

  /** `key` names the record: a second one holds the work only shown such a reply (`SHOWN_PRIVATE_WORK_KEY`), whose own reply does not mark the next turn. */
  constructor(kv: OutsideStorage, key = PRIVATE_WORK_KEY) {
    this.#kv = kv;
    this.#key = key;
  }

  /** The work `id` read private data. */
  note(id: string): void {
    const held = this.#held();
    if (!held.includes(id)) {
      this.#kv.put(this.#key, [...held, id].slice(-MOST_PRIVATE_WORK));
    }
  }

  /** The work `id` was noted for words that never reached it. */
  forget(id: string): void {
    const held = this.#held();
    if (held.includes(id)) {
      this.#kv.put(
        this.#key,
        held.filter((each) => each !== id),
      );
    }
  }

  /** Whether the work `id` was noted, whatever the object has been through since. */
  has(id: string): boolean {
    return this.#held().includes(id);
  }

  #held(): string[] {
    const held: unknown = this.#kv.get(this.#key);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }
}

/** Whether the reply `seq` is left out of the sweep: at or below `floor`, or noted as a reply of private work. */
export function replyLeftOut(seq: number, floor: number, noted: (seq: number) => boolean): boolean {
  return seq <= floor || noted(seq);
}

/** Whether a command's answer is the person's mail: `sylo mail`, the Mac's mail reads, or a mail connector's read tool. */
export function readsMail(answer: { readonly namespace: string; readonly action: string; readonly flags: Readonly<Record<string, unknown>> }): boolean {
  if (answer.namespace === "mail") {
    return true;
  }
  if (answer.namespace === "mac") {
    return /^mail/u.test(answer.action) && !/send|draft|reply|forward/u.test(answer.action);
  }
  const tool = answer.namespace === "app" ? answer.flags.tool : undefined;
  return typeof tool === "string" && /mail|inbox|outlook|gmail/iu.test(tool) && !/send|draft|reply|forward|create/iu.test(tool);
}

/** Whether a command's answer is private: the person's Personal Info, their Vault or their mail, or what a contact wrote to them (the commands spec, rule 281). */
export function readsPrivate(answer: { readonly namespace: string; readonly action: string; readonly flags: Readonly<Record<string, unknown>> }): boolean {
  const contactsWords = answer.namespace === "people" && answer.action === "inbox";
  return answer.namespace === "details" || answer.namespace === "vault" || contactsWords || readsMail(answer);
}

/** What the object knows of outside words: a task that read some, a reply written by a turn that had, a reply that may restate them. */
export interface OutsideSources {
  readonly runs: (runs: readonly string[]) => boolean;
  readonly replies: (seqs: readonly number[]) => boolean;
  readonly restated: (seqs: readonly number[]) => boolean;
}

/** Whether a view of the history (notes watched for outside content, the tasks and the replies in it) holds outside words. */
export function outsideInView(
  view: { readonly notes: boolean; readonly runs: readonly string[]; readonly seqs: readonly number[] },
  sources: OutsideSources,
): boolean {
  return view.notes || sources.runs(view.runs) || sources.replies(view.seqs) || sources.restated(view.seqs);
}

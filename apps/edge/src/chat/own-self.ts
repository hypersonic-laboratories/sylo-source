// What the backend last said of the account itself, for its chats (docs/specs/chats/v1.md, rules 7 and 15; the backend API spec, rules 207 and 239): who its contacts
// are, whether it may send, and what its line is now. One answer at a time is on its way, and what wants one shares it.

import type { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Parsed, SyloBackend } from "../sylo-backend.ts";
import type { LineStatement } from "./own-object.ts";
import { againAt, SELF_EARLY_MS, SELF_FRESH_MS } from "./own-rules.ts";

export type SelfBody = Parsed<typeof responseSchemas.get_people_self>;

/** An answer, with when it was asked for and how many lock-outs the pinned chain had then: what happened after that it can't know. */
export interface SelfSaid {
  readonly askedAt: number;
  readonly rotations: number;
  readonly restricted: boolean;
  readonly terms: boolean;
  readonly blocks: ReadonlySet<string>;
  /** Undefined from a backend older than this member: it says nothing of who is a contact, and never that someone isn't. */
  readonly contacts: ReadonlySet<string> | undefined;
  readonly first: Uint8Array | undefined;
  readonly tip: LineStatement | undefined;
}

function saidOf(body: SelfBody, asked: Pick<SelfSaid, "askedAt" | "rotations">): SelfSaid {
  const id = body.tip === undefined ? undefined : decodeBase64url(body.tip.id);
  return {
    ...asked,
    restricted: body.restricted,
    terms: body.terms_ok,
    blocks: new Set(body.blocks),
    contacts: body.contacts === undefined ? undefined : new Set(body.contacts),
    first: body.first === undefined ? undefined : decodeBase64url(body.first),
    tip: body.tip === undefined || id === undefined ? undefined : { n: body.tip.n, id },
  };
}

export interface OwnSelfHost {
  readonly backend: Pick<SyloBackend, "peopleSelf"> | undefined;
  readonly now: () => number;
  /** How many lock-outs the pinned chain has. */
  readonly rotations: () => number;
  /** An ask goes out: what this gives is handed the answer, so that what came before the ask is told from what came after. */
  readonly asks: () => (said: SelfSaid) => void;
  readonly log: (fields: { readonly ok: boolean; readonly code?: string }) => void;
}

export class OwnSelf {
  readonly #host: OwnSelfHost;
  #said: SelfSaid | undefined;
  #asking: Promise<boolean> | undefined;
  /** The last ask that went out, answered or not: when, and with how many lock-outs in the pinned chain. */
  #last: Pick<SelfSaid, "askedAt" | "rotations"> | undefined;
  #asks = 0;
  #answered = 0;
  #failed = 0;
  #unknown = false;

  constructor(host: OwnSelfHost, kept: SelfSaid | undefined) {
    this.#host = host;
    this.#said = kept;
    this.#last = kept;
  }

  get said(): SelfSaid | undefined {
    return this.#said;
  }

  /** How many asks went out in this life of the object: the answer to a later one knows what is so now. */
  get asks(): number {
    return this.#asks;
  }

  /** Which of those asks gave the answer that is here; 0 for one from an earlier life. */
  get answered(): number {
    return this.#answered;
  }

  /** The backend's last word was that it holds no such account. */
  get unknown(): boolean {
    return this.#unknown;
  }

  /** An answer is here that is at most this old, and was asked for since the account's last lock-out. */
  fresh(ms: number): boolean {
    const said = this.#said;
    return said !== undefined && this.#since(said) <= ms && said.rotations === this.#host.rotations();
  }

  /** From when on an early ask may go out (the backend API spec, rule 239): now, when there was none since the last lock-out. */
  earlyAt(): number {
    const last = this.#last;
    const now = this.#host.now();
    return last === undefined || last.rotations !== this.#host.rotations() ? now : now + Math.max(0, SELF_EARLY_MS - this.#since(last));
  }

  /** When the answer here is `SELF_FRESH_MS` old, or after an ask that failed, when it is tried again, at growing gaps. */
  regularAt(): number {
    const last = this.#last;
    if (last === undefined || this.#since(last) === Number.POSITIVE_INFINITY) {
      return this.#host.now();
    }
    return this.#failed === 0 ? last.askedAt + SELF_FRESH_MS : againAt(last.askedAt, this.#failed, SELF_EARLY_MS);
  }

  /** An ask of this object's own is out. */
  get busy(): boolean {
    return this.#asking !== undefined;
  }

  /** A clock that went back makes an ask due, and never puts one off. */
  #since(asked: Pick<SelfSaid, "askedAt">): number {
    const gone = this.#host.now() - asked.askedAt;
    return gone < 0 ? Number.POSITIVE_INFINITY : gone;
  }

  /** Whether an answer at most this old is here, once it was asked for where that is needed and allowed. */
  async upTo(ms: number): Promise<boolean> {
    if (!this.fresh(ms)) {
      await this.early();
    }
    return this.fresh(ms);
  }

  /** Asks, or waits for the ask that is out, unless the last one is too short a time ago. */
  async early(): Promise<void> {
    if (this.#asking !== undefined || this.earlyAt() <= this.#host.now()) {
      await this.ask();
    }
  }

  /** Asks now, or waits for the ask that is out: true when it was answered. */
  ask(): Promise<boolean> {
    this.#asking ??= this.#ask().finally(() => {
      this.#asking = undefined;
    });
    return this.#asking;
  }

  async #ask(): Promise<boolean> {
    const { backend, log } = this.#host;
    if (backend === undefined) {
      return false;
    }
    const take = this.opens();
    const answer = await backend.peopleSelf().catch(() => ({ ok: false, code: "unreachable" }) as const);
    this.#failed = answer.ok ? 0 : this.#failed + 1;
    this.#unknown = !answer.ok && answer.code === "unknown_account";
    log(answer.ok ? { ok: true } : { ok: false, code: answer.code });
    if (answer.ok) {
      take(answer.body);
    }
    return answer.ok;
  }

  /** An ask goes out, this object's own or the one of the route between two people's Sylos: what takes its answer. One older than what is here changes nothing. */
  opens(): (body: SelfBody) => void {
    const asked = { askedAt: this.#host.now(), rotations: this.#host.rotations() };
    this.#last = asked;
    this.#asks += 1;
    const ask = this.#asks;
    const landed = this.#host.asks();
    return (body) => {
      const newer = this.#said !== undefined && this.#said.askedAt > asked.askedAt && this.#since(this.#said) < Number.POSITIVE_INFINITY;
      if (!newer) {
        this.#said = saidOf(body, asked);
        this.#unknown = false;
        this.#answered = ask;
        landed(this.#said);
      }
    };
  }
}

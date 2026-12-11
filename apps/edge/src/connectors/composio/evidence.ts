// The evidence of how wide Sylo got a person's grant at a provider (connectors spec, rules 74, 78 and 79, from 1.32): one note per person, by connector and
// subject, of the widest reach at which Sylo got a grant. A provider keeps one grant per person and app and only ever adds scopes to it (Slack: a token's scopes
// cannot be narrowed), and on an app Composio shares among its customers a wide grant may be another product's. So "did Sylo make the grant wider than what is
// still needed" is answered from this note and nothing else: it outlives the record of a connection (which is deleted at removal and replaced at a reconnect),
// it is raised by every flow Sylo started that left a connected account at Composio, whether or not the connect then went through, it is lowered by what the
// provider says of the grant, and it is spent by revoking. Content-free: the subject is stored as a digest, never in the clear, and nothing here is logged.
//
// A flow that left an account whose subject was never read raises nothing of any subject's: its evidence is kept under the flow (`Pending`, by its Composio
// account) until the provider names whose grant it is, and is then folded into that subject's note (`fold`). Until then it counts for no subject, so it cannot
// lower, lend or take the place of another's, and flows that settle together each write only their own key.
//
// Every statement about a grant has a time, from one logical clock kept with the notes (`tick`): a flow raises at the time it came back from the provider's page,
// a grant read shows what the provider held when it was asked, and a revocation spends what was held then. Statements are ordered by when they were asked, not
// by when their answer arrived: a reading asked before the note's latest reading or revocation changes nothing (a newer one already says what it said), a note is
// lowered by a reading only if no flow raised it after that reading was asked (so a connect that finishes late cannot take back a raise made while it waited),
// and a flow folded in late counts only if no reading or revocation of the subject was asked after the flow came back (that reading already includes the
// flow's scopes).
//
// Where Sylo cannot tell whose grant a held flow left, it leans to revoking, as it did before the notes: `unattributed` is the widest reach any such flow may
// have given, and every subject's reach is at least that (`reach`'s floor), so a removal revokes, a sheet says so, and a sealed reach keeps it through a loss of
// storage. A flow let go without ever being read counts for every subject there is (`fold`, once for each), and for nobody's connection if there is none.
import { type GrantReach, grantReaches, type PermissionLevel, permissionLevels, widerReach } from "@sylo/protocol/connectors/record";

interface Kv {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list(options: { prefix: string }): Iterable<[string, unknown]>;
}

/** Where the notes are kept in the object's storage: one key per connector and subject. */
const NOTES = "composioGrantEvidence:";
/** Where the flows whose subject was never read are kept: one key per connector and Composio account. */
const PENDING = "composioGrantPending:";
/** The logical clock the notes are ordered by. */
const CLOCK = "composioGrantClock";

/** What is known of a subject's grant: the widest reach, when a flow last raised it, and when a reading or a revocation last settled it. */
interface Note {
  readonly reach: GrantReach;
  readonly raisedAt: number;
  readonly shownAt: number;
}

/** A flow that came back from the provider's page and left an account Composio lists usable, whose subject was never read: what it may have widened, and the account to ask again. */
export interface Pending {
  readonly account: string;
  readonly auth: string;
  /** The level the flow asked: what it may have widened the grant to. */
  readonly reach: PermissionLevel;
  /** When the flow came back (`tick`). */
  readonly since: number;
  /** The wall time of `since`, for the bound on how long Sylo keeps asking. */
  readonly sinceMs: number;
  /** The reconciles in a row that could not read whose it is. */
  readonly misses: number;
}

function isReach(value: unknown): value is GrantReach {
  return typeof value === "string" && (grantReaches as readonly string[]).includes(value);
}

function isLevel(value: unknown): value is PermissionLevel {
  return typeof value === "string" && (permissionLevels as readonly string[]).includes(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function lowerReach(a: GrantReach, b: GrantReach): GrantReach {
  return grantReaches.indexOf(a) <= grantReaches.indexOf(b) ? a : b;
}

/** A note as stored: a bare reach (a note from before the times) counts as settled at the beginning. */
function noteOf(value: unknown): Note | undefined {
  if (isReach(value)) {
    return { reach: value, raisedAt: 0, shownAt: 0 };
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { reach, raisedAt, shownAt } = value as Record<string, unknown>;
  return isReach(reach) && isCount(raisedAt) && isCount(shownAt) ? { reach, raisedAt, shownAt } : undefined;
}

function pendingOf(account: string, value: unknown): Pending | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { auth, reach, since, sinceMs, misses } = value as Record<string, unknown>;
  return typeof auth === "string" && isLevel(reach) && isCount(since) && isCount(sinceMs) && isCount(misses)
    ? { account, auth, reach, since, sinceMs, misses }
    : undefined;
}

/** A digest of the subject, as the storage key names it: a Slack workspace and user are not kept in the clear. */
async function digestOf(subject: string): Promise<string> {
  const bytes = new TextEncoder().encode(subject);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...hash.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class GrantEvidence {
  readonly #kv: Kv;

  constructor(kv: Kv) {
    this.#kv = kv;
  }

  /** The next time on the logical clock. Storage reads and writes of a Durable Object do not interleave, so two callers never get the same one. */
  tick(): number {
    const held = this.#kv.get(CLOCK);
    const next = (isCount(held) ? held : 0) + 1;
    this.#kv.put(CLOCK, next);
    return next;
  }

  async #key(connector: string, subject: string): Promise<string> {
    return `${NOTES}${connector}:${await digestOf(subject)}`;
  }

  /** Reads, changes and writes a subject's note without a wait in between, so that flows settling together each keep the other's change. */
  async #change(connector: string, subject: string, change: (held: Note | undefined) => Note): Promise<void> {
    const key = await this.#key(connector, subject);
    this.#kv.put(key, change(noteOf(this.#kv.get(key))));
  }

  /** The note of the subject's own, undefined where none was ever written. */
  async own(connector: string, subject: string): Promise<GrantReach | undefined> {
    return noteOf(this.#kv.get(await this.#key(connector, subject)))?.reach;
  }

  /**
   * How wide Sylo may have got the subject's grant: its note, which starts from `seed` (what the records say) where it has none, and never less than `floor`
   * (`unattributed`: what flows nobody could name the subject of may have added), which is not kept in the note. No subject, no grant: `none`.
   */
  async reach(connector: string, subject: string | undefined, seed: () => GrantReach, floor: GrantReach = "none"): Promise<GrantReach> {
    if (subject === undefined) {
      return "none";
    }
    const key = await this.#key(connector, subject);
    const held = noteOf(this.#kv.get(key));
    if (held !== undefined) {
      return widerReach(held.reach, floor);
    }
    const reach = seed();
    this.#kv.put(key, { reach, raisedAt: 0, shownAt: 0 } satisfies Note);
    return widerReach(reach, floor);
  }

  /** How wide the flows held without a subject (but `except`, the accounts of flows still under way, which their own verify settles) may have made any subject's grant. */
  unattributed(connector: string, except: ReadonlySet<string>): GrantReach {
    return this.pending(connector).reduce<GrantReach>((widest, held) => (except.has(held.account) ? widest : widerReach(widest, held.reach)), "none");
  }

  /** Raises the note: a flow Sylo started, which came back at `at`, got the subject's grant to at least `reach`. A subject with no note starts from `seed`. */
  async raise(connector: string, subject: string, reach: GrantReach, at: number, seed: () => GrantReach): Promise<void> {
    await this.#change(connector, subject, (held) => {
      const base = held ?? { reach: seed(), raisedAt: 0, shownAt: 0 };
      return { reach: widerReach(base.reach, reach), raisedAt: Math.max(base.raisedAt, at), shownAt: base.shownAt };
    });
  }

  /**
   * The provider showed, asked at `asked`, a grant of the subject within `level`'s table. `granted`: that is a flow's own grant read, and the note is now `level`;
   * `observed`: a connection's, and the note comes down to `level` and no further. Neither takes back a raise made after the reading was asked.
   */
  async show(connector: string, subject: string, level: GrantReach, asked: number, how: "granted" | "observed"): Promise<void> {
    await this.#change(connector, subject, (held) => {
      if (held === undefined) {
        return { reach: level, raisedAt: 0, shownAt: asked };
      }
      // a reading asked before the latest one (or a revocation) says nothing the newer one does not: it changes nothing, whenever its answer came
      if (asked < held.shownAt) {
        return held;
      }
      // a raise made after the reading was asked stands; otherwise the reading is the level (a flow's own) or the lower of it and the note (a connection's)
      let reach = held.reach;
      if (held.raisedAt <= asked) {
        reach = how === "granted" ? level : lowerReach(held.reach, level);
      }
      return { reach, raisedAt: held.raisedAt, shownAt: Math.max(held.shownAt, asked) };
    });
  }

  /**
   * Spends the note: Sylo revoked the grant, asked at `at` (taken before the revocation was sent, so that a flow that came back while it was in flight is not taken
   * for part of it), and nothing of what it asked for before is left (unless a reading asked since then, which may hold a grant made after, says otherwise). The notes of other subjects, and flows that came back since, are not touched.
   */
  async spend(connector: string, subject: string | undefined, at = this.tick()): Promise<void> {
    if (subject === undefined) {
      return;
    }
    await this.#change(connector, subject, (held) =>
      // a reading asked after the revocation was sent may hold a grant made since, so it stands (the leaning is to revoke again, not to forget)
      held !== undefined && held.shownAt > at ? held : { reach: "none", raisedAt: held?.raisedAt ?? 0, shownAt: Math.max(held?.shownAt ?? 0, at) },
    );
  }

  /** Keeps a flow whose subject was never read, under its Composio account: what it may have widened is nobody's note until the provider says whose. */
  hold(connector: string, flow: Pick<Pending, "account" | "auth" | "reach" | "since" | "sinceMs">): void {
    this.#kv.put(`${PENDING}${connector}:${flow.account}`, { auth: flow.auth, reach: flow.reach, since: flow.since, sinceMs: flow.sinceMs, misses: 0 });
  }

  /** The flow is settled: it is kept no more. */
  release(connector: string, account: string): void {
    this.#kv.delete(`${PENDING}${connector}:${account}`);
  }

  /** The flows of the connector whose subject was never read and that nothing has settled. */
  pending(connector: string): Pending[] {
    const prefix = `${PENDING}${connector}:`;
    return [...this.#kv.list({ prefix })].flatMap(([key, value]) => {
      const held = pendingOf(key.slice(prefix.length), value);
      return held === undefined ? [] : [held];
    });
  }

  /** The flow's subject could not be read at a reconcile: one more miss. */
  missed(connector: string, held: Pending): void {
    this.#kv.put(`${PENDING}${connector}:${held.account}`, {
      auth: held.auth,
      reach: held.reach,
      since: held.since,
      sinceMs: held.sinceMs,
      misses: held.misses + 1,
    });
  }

  /**
   * The provider named whose grant a held flow left: it is folded into the subject's note and kept no more. It counts unless a reading or a revocation of the
   * subject was asked after the flow came back, which already includes what the flow added (or took it away).
   */
  async fold(connector: string, subject: string, held: Pending, seed: () => GrantReach): Promise<void> {
    this.release(connector, held.account);
    const key = await this.#key(connector, subject);
    const note = noteOf(this.#kv.get(key));
    if (note !== undefined && held.since <= note.shownAt) {
      return;
    }
    const base = note ?? { reach: seed(), raisedAt: 0, shownAt: 0 };
    this.#kv.put(key, { reach: widerReach(base.reach, held.reach), raisedAt: Math.max(base.raisedAt, held.since), shownAt: base.shownAt } satisfies Note);
  }
}

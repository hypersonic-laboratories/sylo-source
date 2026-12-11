// The person's details on your Sylo's side (the client protocol, rules 827 to 835; the commands spec, rules 166 to 169): the list a device reads and
// changes with `details_get` and `detail_op`, and the one `sylo details` reads and changes in a conversation the person is in. The list is kept
// sealed with the profile (`SyloProfile.details`), so it is backed up, restored, exported and erased with it; every change takes its turn with the
// object's other changes, is checked by `applyDetailChange` and is told to every connection that reads details.
//
// A detail is the person's content: what is logged here is the kind of read or op, its outcome and code, and counts, never an id, a type's value
// or a label.

import { CommandError } from "@sylo/cli/command";
import type { AddedFor, DetailsBook } from "@sylo/cli/context";
import type { OwnWords, ProfileStore, SyloProfile } from "@sylo/loop/store";
import {
  applyDetailChange,
  applyPersonChange,
  type BookFor,
  changeOfFrame,
  type Detail,
  type DetailChange,
  type DetailCode,
  type DetailOpFrame,
  type DetailOutcome,
  type DetailReceipt,
  type DetailsFrame,
  type DetailsGetFrame,
  type DetailType,
  detailReceiptSchema,
  detailsFrameSchema,
  type Gone,
  goneAfterChange,
  goneAfterPerson,
  type Held,
  heldDetail,
  heldPerson,
  type Near,
  nameAsSaid,
  orderedDetails,
  type PersonChange,
  type PersonOutcome,
  removedValueForm,
  removedValueMark,
  type Unnamed,
  unnamedDetail,
  type ValueMarks,
  valueGone,
  type WriteOrigin,
  wordsSaid,
} from "@sylo/protocol/client/details";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { visibleText } from "@sylo/protocol/visible-text";
import { normal, type StatedWrite } from "./details-stated.ts";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { newMarkKey, valueDigest } from "./removed-values.ts";
import { wantsKey } from "./sealed-store.ts";

// biome-ignore lint/security/noSecrets: the alphabet of an id, not a secret.
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** An id: `d-` for a detail or `p-` for a person they book for, and ten random base32 characters. */
function newId(prefix: "d" | "p"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}-${Array.from(bytes, (byte) => BASE32[byte & 31]).join("")}`;
}

/** A detail's id: `d-` and ten random base32 characters. */
export function newDetailId(): string {
  return newId("d");
}

/** A person's id: `p-` and ten random base32 characters. */
export function newPersonId(): string {
  return newId("p");
}

export interface DetailsHost {
  readonly profile: ProfileStore;
  /** Whether the profile can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's reads and ops of the person's connections (rule 831). */
  readonly allowance: Allowance;
  readonly now: () => number;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Tells every connection that reads details of the list after a change (rule 830). */
  readonly broadcast: (frame: ServerFrame) => void;
  /** The profile as it is after a change: the object's copy of it is replaced. */
  readonly kept: (profile: SyloProfile) => void;
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly newId?: () => string;
  readonly newPersonId?: () => string;
  readonly log?: Log;
}

/** The turn a command of your Sylo's runs in, for the receipt of a change it makes (rule 835): ids and numbers, as a page's (`PageWork`). */
export interface DetailsWork {
  readonly turn: string;
  readonly thread: () => string | undefined;
  readonly seq: () => number | undefined;
}

/** What `change` came to when there is no profile to keep the details with yet, or it can't be read. */
/** The code a device is told: the person in the app is never held back, so a code that is a command's alone can't reach it. */
function deviceCode(code: DetailCode | "taken_out" | "near" | "unnamed"): DetailCode {
  return code === "taken_out" || code === "near" || code === "unnamed" ? "refused" : code;
}

/**
 * A write a command makes to Personal Info, said plainly: what the write does, the fields it names, and what of it the person's own words have to state in
 * limited work (`statedWrite`): the values it sets (the detail itself, or the name of a person they book for), the words it sets beside them, and what no message can state.
 * A write that sets no value (a removal, a primary) has none, and no person's words can state it (rule 169).
 */
export interface DetailsAsk extends StatedWrite {
  readonly action: string;
  readonly fields: readonly { readonly name: string; readonly value: string }[];
  /**
   * The value is not in the person's own words (`valueSource`): it stands in what they had in view, as drawn, or may be in a picture of theirs or in speech they
   * dictated. It may be something Sylo relayed from outside, so the check of a value they were shown (`shown-value.ts`) has run, in every turn a clean one included,
   * before the write is judged: what is left to the person's own words is what is set beside the value (`statedBeside`), in limited work.
   */
  readonly lent?: true;
}

/**
 * Whether the person saw this exact value, which they did not type, and asked to keep it: the host's check of a value they were shown (`ask.fields` carries its `Type` and
 * `Value`). Made in every turn, a clean one included, with no card asked. It is shown the person's own words, Sylo's reply as drawn, a message they quoted and their picture,
 * and never what the work read from outside.
 */
export type DetailsShown = (ask: DetailsAsk) => Promise<boolean>;

/** Whether the work is clear of outside content, so a write may be made: the one test of limited work (`Sylo.#limited`, rule 37), with no model call. */
export type DetailsAsked = (ask: DetailsAsk) => Promise<boolean>;

/**
 * What the person said in the turn's messages and before them (`own`), what they were asked just before and answered (`context`), and the messages the
 * turn answers alone (`answered`, each apart, as they wrote them and not what they quoted); none where it is not a turn of theirs.
 */
export type DetailsSaid = () => Promise<
  | {
      /** Their own messages only, read at the one door (`ownMessages`): what they typed or dictated, never the label of an option they tapped, each with the way speech writes it when it was dictated. */
      readonly own: readonly OwnWords[];
      /** What their messages answer or quote, as stored (Markdown); read as drawn. */
      readonly context: readonly string[];
      /** The messages the turn answers alone, each apart as they wrote them and not what they quoted: what limited work's write has to be stated in. */
      readonly answered: readonly string[];
      /** Sylo's reply that was on their screen, already as drawn (`visibleText`): the one reading of what was in view, the check's too. */
      readonly previous?: readonly string[];
      /** A message the turn answers carries a picture. */
      readonly pictured?: boolean;
      /** One of the messages the turn answers was dictated (an earlier message never counts). */
      readonly dictated?: boolean;
    }
  | undefined
>;

/**
 * The refusal of a command's `--back`, in every turn: what they took out of Personal Info is put back by them, in Personal Info, never by a command. A message that only
 * mentions the value (an address to cc, a person to book) or a tap on an option is not that ask, and no command can tell the two apart, so none puts it back (#1925).
 */
function putBackIsTheirs(): CommandError {
  return new CommandError({
    code: "not_allowed",
    message: "Nothing was saved: what they took out of Personal Info is put back by them, in Personal Info, not by a command.",
    hint: "Leave --back off. Using it for what they ask now is not keeping it; tell them they can put it back in Personal Info.",
  });
}

type Unreadable = { readonly ok: false; readonly code: "unavailable" | "no_keys" };

function receiptChange(change: DetailChange, same: boolean): DetailReceipt["change"] {
  if (change.op === "remove") {
    return "removed";
  }
  return same ? "same" : "kept";
}

/**
 * What a detail change does that nothing it names says, read off a dry run of the store's own rules (`applyDetailChange`, pure) before anything is kept: it
 * becomes the main one of its type for whoever it is for, because none of that type was kept. The flag `--primary` is barred apart; this is the same effect
 * reached by default, which a message cannot state either (rule 169). A change the rules refuse or that changes nothing has no such effect.
 */
function _primaryByDefault(list: readonly Detail[], people: readonly BookFor[], change: DetailChange): string[] {
  if (change.op !== "put") {
    return [];
  }
  const made = applyDetailChange(list, change, 0, () => "d-dryrunxxxx", people);
  if (!made.ok) {
    return [];
  }
  const now = made.list.find((detail) => detail.id === made.id);
  const was = list.find((detail) => detail.id === made.id);
  // A detail that was the main one of its type already, and still is of that type, takes nothing by default. One that changes its type is a new one of the type it becomes (a kept
  // "other" number said again as an id), the main one if none of that type was kept, which no message states either.
  if (now === undefined || now.primary !== true || (was?.primary === true && was.type === now.type)) {
    return [];
  }
  const whose = now.for === undefined ? "them" : (people.find((person) => person.id === now.for)?.name ?? "that person");
  return [`it would be the first ${now.type} kept for ${whose}, so the main one`];
}

/** A change as it is kept: every text it sets in its normal form (`normal`), so what is stated and what is kept are one. */
function normalChange(change: DetailChange): DetailChange {
  if (change.op !== "put") {
    return change;
  }
  const { detail } = change;
  return {
    ...change,
    detail: {
      ...detail,
      value: normal(detail.value),
      ...(detail.label === undefined ? {} : { label: normal(detail.label) }),
      ...(detail.expires === undefined ? {} : { expires: normal(detail.expires) }),
      ...(detail.country === undefined ? {} : { country: normal(detail.country) }),
    },
  };
}

export class Details {
  readonly #host: DetailsHost;
  readonly #log: Log;

  constructor(host: DetailsHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The details as kept, in no particular order; none while there is no profile. Throws what the store throws. */
  async list(): Promise<readonly Detail[]> {
    return (await this.#host.profile.get())?.details ?? [];
  }

  /** The people the person books for, in the order kept; none while there is no profile. Throws what the store throws. */
  async people(): Promise<readonly BookFor[]> {
    return (await this.#host.profile.get())?.people ?? [];
  }

  /** What the person took away, newest last; none while there is no profile. Throws what the store throws. */
  async gone(): Promise<readonly Gone[]> {
    return (await this.#host.profile.get())?.gone ?? [];
  }

  /** The details as kept, or undefined while they can't be read (a sealed Sylo without a session's keys): a task's line of kinds says nothing then. */
  async listIfReady(): Promise<readonly Detail[] | undefined> {
    return this.#host.ready() ? await this.list() : undefined;
  }

  /**
   * The names the person gave of themselves (their full or legal name, beside the one they go by), or undefined while they can't be read. Not a
   * name kept for someone they book for (`for`): that is another person.
   */
  async ownNamesIfReady(): Promise<readonly string[] | undefined> {
    const listed = await this.listIfReady();
    return listed?.flatMap((detail) => (detail.type === "name" && detail.for === undefined ? [detail.value] : []));
  }

  /** The people they book for, or undefined while they can't be read: a task's line names none then. */
  async peopleIfReady(): Promise<readonly BookFor[] | undefined> {
    return this.#host.ready() ? await this.people() : undefined;
  }

  /**
   * Makes `change`, in its turn with the object's other changes, and tells every connection of the list after it. A profile is needed to keep
   * the details with: before the person has one (their Sylo not yet named), a change is `unavailable`.
   */
  /** `judge` is the test the write passes in its own turn of the queue, before anything is kept: it throws the refusal, and returns when the write may go on. */
  async change(
    change: DetailChange,
    work?: DetailsWork,
    origin: WriteOrigin = {},
    judge?: () => Promise<void>,
  ): Promise<DetailOutcome | Unreadable | Held | Unnamed> {
    return this.#changed(change, work, (task) => this.#host.serialize(task), origin, judge);
  }

  /**
   * `change` for a caller that already holds a turn of the object's queue (a sweep's or an import's step, which keeps a detail while it writes): the same
   * change without queueing behind the turn it is in, which would wait out the queue's hold. The writer says in `origin` where it read the value (`says`, `quotes`):
   * every write but the person's own meets `unnamedDetail`, so one that says nothing keeps only a birthday or a name.
   */
  async changeInTurn(change: DetailChange, origin: WriteOrigin = {}): Promise<DetailOutcome | Unreadable | Held | Unnamed> {
    return this.#changed(change, undefined, (task) => task(), origin);
  }

  async #changed(
    change: DetailChange,
    work: DetailsWork | undefined,
    inTurn: <T>(task: () => Promise<T>) => Promise<T>,
    origin: WriteOrigin,
    judge?: () => Promise<void>,
  ): Promise<DetailOutcome | Unreadable | Held | Unnamed> {
    if (!this.#host.ready()) {
      return { ok: false, code: "no_keys" };
    }
    const done = await inTurn(async () => {
      if (judge !== undefined) {
        await judge();
      }
      // The one gate of every writer but the person in the app, after the work's own limit (a value a page holds is refused as that, whatever words are given): a value is kept only as the words they said name it.
      return unnamedDetail(change, origin) ?? (await this.#apply(change, origin));
    });
    if (!("outcome" in done)) {
      return done;
    }
    const { outcome, type, people, whose } = done;
    if (outcome.ok && (!outcome.same || work !== undefined)) {
      const receipt = work === undefined || type === undefined ? undefined : this.#receipt(work, receiptChange(change, outcome.same), outcome.id, type, whose);
      this.#host.broadcast({
        type: "details",
        details: orderedDetails(outcome.list, people),
        people: [...people],
        ...(receipt === undefined ? {} : { receipt }),
      });
    }
    return outcome;
  }

  /**
   * Makes a change to the people they book for, in its turn, and tells every connection of the list after it. Taking a person away takes their details with
   * them (rule 1017).
   */
  async person(change: PersonChange, origin: WriteOrigin = {}, judge?: () => Promise<void>): Promise<PersonOutcome | Unreadable | Held | Near> {
    if (!this.#host.ready()) {
      return { ok: false, code: "no_keys" };
    }
    const outcome = await this.#host.serialize(async () => {
      if (judge !== undefined) {
        await judge();
      }
      return this.#applyPerson(change, origin);
    });
    if (outcome.ok && !outcome.same) {
      this.#host.broadcast({ type: "details", details: orderedDetails(outcome.details, outcome.people), people: [...outcome.people] });
    }
    return outcome;
  }

  /**
   * Keeps a person and a detail for them as one write, in its turn: both are made by the store's rules on the same list, refused as a whole when either is, and kept
   * with the profile once, so a refusal leaves nothing behind, not even the person, and the answer is what is kept.
   */
  async add(
    person: Extract<PersonChange, { readonly op: "person" }>,
    put: Extract<DetailChange, { readonly op: "put" }>,
    work: DetailsWork | undefined,
    origin: WriteOrigin = {},
    judge?: () => Promise<void>,
  ): Promise<
    | Extract<AddedFor, { readonly stage: "person" }>
    | { readonly stage: "detail"; readonly outcome: DetailOutcome | Held | Unreadable | Unnamed; readonly person: BookFor | undefined }
  > {
    if (!this.#host.ready()) {
      return { stage: "detail", outcome: { ok: false, code: "no_keys" }, person: undefined };
    }
    const done = await this.#host.serialize(async () => {
      if (judge !== undefined) {
        await judge();
      }
      // The same gate every other writer's detail meets (`#changed`): the value is kept only as the words they said name it.
      const unnamed = unnamedDetail(put, origin);
      return unnamed === undefined
        ? this.#applyAdd(person, put, origin)
        : ({ stage: "detail", outcome: unnamed, person: undefined, people: [], changed: false } as const);
    });
    if (done.stage === "detail" && done.outcome.ok && (!done.outcome.same || done.changed || work !== undefined)) {
      const { list, id, same } = done.outcome;
      const kept = list.find((detail) => detail.id === id);
      const receipt = work === undefined || kept === undefined ? undefined : this.#receipt(work, same ? "same" : "kept", kept.id, kept.type, kept.for);
      this.#host.broadcast({
        type: "details",
        details: orderedDetails(list, done.people),
        people: [...done.people],
        ...(receipt === undefined ? {} : { receipt }),
      });
    }
    return done.stage === "person" ? { stage: "person", outcome: done.outcome } : { stage: "detail", outcome: done.outcome, person: done.person };
  }

  async #applyAdd(
    person: Extract<PersonChange, { readonly op: "person" }>,
    put: Extract<DetailChange, { readonly op: "put" }>,
    origin: WriteOrigin,
  ): Promise<
    | { readonly stage: "person"; readonly outcome: Extract<PersonOutcome, { readonly ok: false }> | Held | Near }
    | {
        readonly stage: "detail";
        readonly outcome: DetailOutcome | Held | Unreadable;
        readonly person: BookFor | undefined;
        readonly people: readonly BookFor[];
        readonly changed: boolean;
      }
  > {
    const profile = await this.#host.profile.get();
    if (profile === undefined) {
      return { stage: "detail", outcome: { ok: false, code: "unavailable" }, person: undefined, people: [], changed: false };
    }
    const [details, people, gone] = [profile.details ?? [], profile.people ?? [], profile.gone ?? []];
    const turnedAway = heldPerson(gone, people, person, origin);
    if (turnedAway !== undefined) {
      return { stage: "person", outcome: turnedAway };
    }
    const madePerson = applyPersonChange(people, details, person, this.#host.now(), this.#host.newPersonId ?? newPersonId);
    if (!madePerson.ok) {
      return { stage: "person", outcome: madePerson };
    }
    const kept = madePerson.people.find((each) => each.id === madePerson.id);
    const change: Extract<DetailChange, { readonly op: "put" }> = { ...put, detail: { ...put.detail, for: madePerson.id } };
    const made = applyDetailChange(madePerson.details, change, this.#host.now(), this.#host.newId ?? newDetailId, madePerson.people);
    if (!made.ok) {
      return { stage: "detail", outcome: made, person: kept, people, changed: false };
    }
    const goneAfter = goneAfterPerson(gone, person, people, this.#host.now(), origin);
    if (!made.same) {
      const values = await this.#valueMarks(goneAfter, change, madePerson.details, madePerson.people);
      const mark = heldDetail(goneAfter, change, made.list.length > madePerson.details.length, origin, values.matched);
      if (mark !== undefined) {
        return { stage: "detail", outcome: mark, person: kept, people, changed: false };
      }
      await this.#keep(
        profile,
        made.list,
        madePerson.people,
        goneAfterChange(goneAfter, change, madePerson.details, madePerson.people, this.#host.now(), origin, values),
      );
    } else if (!madePerson.same) {
      await this.#keep(profile, made.list, madePerson.people, goneAfter);
    }
    return { stage: "detail", outcome: made, person: kept, people: madePerson.people, changed: !madePerson.same };
  }

  async #applyPerson(change: PersonChange, origin: WriteOrigin): Promise<PersonOutcome | Unreadable | Held | Near> {
    const profile = await this.#host.profile.get();
    if (profile === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const turnedAway = heldPerson(profile.gone ?? [], profile.people ?? [], change, origin);
    if (turnedAway !== undefined) {
      return turnedAway;
    }
    const made = applyPersonChange(profile.people ?? [], profile.details ?? [], change, this.#host.now(), this.#host.newPersonId ?? newPersonId);
    if (made.ok && !made.same) {
      await this.#keep(profile, made.details, made.people, goneAfterPerson(profile.gone ?? [], change, profile.people ?? [], this.#host.now(), origin));
    }
    return made;
  }

  // Keeps the details, the people and what they took away with the profile and replaces the object's copy of it.
  async #keep(profile: SyloProfile, details: readonly Detail[], people: readonly BookFor[], gone: readonly Gone[]): Promise<void> {
    const { details: _details, people: _people, gone: _gone, ...rest } = profile;
    const next: SyloProfile = {
      ...rest,
      ...(details.length === 0 ? {} : { details }),
      ...(people.length === 0 ? {} : { people }),
      ...(gone.length === 0 ? {} : { gone }),
    };
    await this.#host.profile.set(next);
    this.#host.kept(next);
  }

  // The marks of values a change meets or makes (rule 1017): the removed value a put keeps, and the value a removal or an edit takes out of a detail, whose mark is made only if the person
  // makes the change (`goneAfterChange`). Made here, before the pure rules, as the digests need a key.
  async #valueMarks(gone: readonly Gone[], change: DetailChange, before: readonly Detail[], people: readonly BookFor[]): Promise<ValueMarks> {
    const matched = change.op === "put" ? await removedValueMark(gone, change.detail.for, change.detail, valueDigest) : undefined;
    const was = change.op === "primary" ? undefined : before.find((detail) => detail.id === change.id);
    const leaves =
      was !== undefined &&
      (change.op === "remove" || (change.op === "put" && removedValueForm(change.detail.type, change.detail.value) !== removedValueForm(was.type, was.value)));
    const taken = leaves
      ? await valueGone(
          gone,
          was,
          people.find((person) => person.id === was.for),
          this.#host.now(),
          newMarkKey(),
          valueDigest,
        )
      : undefined;
    return { ...(matched === undefined ? {} : { matched }), ...(taken === undefined ? {} : { taken }) };
  }

  // The change itself, in its turn: kept with the profile when it changed anything, with the type of the detail it was about and whose it is.
  async #apply(
    change: DetailChange,
    origin: WriteOrigin,
  ): Promise<{
    readonly outcome: DetailOutcome | Unreadable | Held;
    readonly type?: DetailType;
    readonly people: readonly BookFor[];
    readonly whose?: string;
  }> {
    const profile = await this.#host.profile.get();
    if (profile === undefined) {
      return { outcome: { ok: false, code: "unavailable" }, people: [] };
    }
    const before = profile.details ?? [];
    const people = profile.people ?? [];
    const made = applyDetailChange(before, change, this.#host.now(), this.#host.newId ?? newDetailId, people);
    if (!made.ok) {
      return { outcome: made, people };
    }
    if (!made.same) {
      const gone = profile.gone ?? [];
      const values = await this.#valueMarks(gone, change, before, people);
      const mark = heldDetail(gone, change, made.list.length > before.length, origin, values.matched);
      if (mark !== undefined) {
        return { outcome: mark, people };
      }
      await this.#keep(profile, made.list, people, goneAfterChange(gone, change, before, people, this.#host.now(), origin, values));
    }
    const kept = made.list.find((detail) => detail.id === made.id) ?? before.find((detail) => detail.id === made.id);
    return { outcome: made, people, ...(kept === undefined ? {} : { type: kept.type }), ...(kept?.for === undefined ? {} : { whose: kept.for }) };
  }

  // The receipt of a change a command made in a turn (rule 835), sent with the list: ids and fixed words, never a value or a label.
  #receipt(work: DetailsWork, change: DetailReceipt["change"], id: string, type: DetailType, whose: string | undefined): DetailReceipt | undefined {
    const thread = work.thread();
    const seq = work.seq();
    const receipt: DetailReceipt = {
      change,
      id,
      type,
      ...(whose === undefined ? {} : { for: whose }),
      turn: work.turn,
      ...(thread === undefined ? {} : { thread }),
      ...(seq === undefined ? {} : { seq }),
    };
    return detailReceiptSchema.safeParse(receipt).success ? receipt : undefined;
  }

  /** A device asks for the details: answered on its connection alone with one `details`. */
  async get(socket: WebSocket, frame: DetailsGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "get", async () => ({ ok: true, list: await this.list(), people: await this.people() }));
  }

  /** A device changes the details: answered on its connection with the list after it, which every other connection is told of too. */
  async op(socket: WebSocket, frame: DetailOpFrame): Promise<void> {
    await this.#answer(socket, frame.opId, frame.op, async () => {
      const change = changeOfFrame(frame);
      // The person in the app: what they change is theirs to change, and a thing they take away is marked so no other writer brings it back.
      const origin: WriteOrigin = { app: true };
      if (change.op === "person" || change.op === "person_remove") {
        const made = await this.person(change, origin);
        return made.ok ? { ok: true, list: made.details, people: made.people, id: made.id } : { ok: false, code: deviceCode(made.code) };
      }
      const outcome = await this.change(change, undefined, origin);
      return outcome.ok ? { ok: true, list: outcome.list, people: await this.people(), id: outcome.id } : { ok: false, code: deviceCode(outcome.code) };
    });
  }

  /**
   * The book `sylo details` reads and changes through, refusing a change outside a conversation the person is in (rule 167). Every write that book makes
   * (a save, a rewrite, a removal, a primary and a person kept) meets `asked` first: Personal Info is what tasks fill into forms and bookings.
   * A turn that read nothing passes them all. Once a page, a mail or a task report was read, a write is made only when the person's own message states the whole of
   * it (`statedWrite`): every value it sets and every word beside it (a label, a country, an expiry, whom it is for, how they are related) as a whole span of the
   * message the turn answers, and nothing a message cannot say (`--primary`, `--other`). Outside content can't supply any of it, and the person can always state it.
   * A removal and a primary set no value, so after a read none is made (rule 169).
   */
  book(_mayChange: () => boolean, work: DetailsWork | undefined, _asked: DetailsAsked, said: DetailsSaid, _shown?: DetailsShown): DetailsBook {
    const unready = (): CommandError =>
      new CommandError({ code: "unavailable", message: "Their details can't be read right now.", hint: "Say so; they can try again soon." });
    return {
      list: async () => {
        if (!this.#host.ready()) {
          throw unready();
        }
        const listed = await this.list();
        this.#log("details.command", { op: "list", outcome: "done", details: listed.length });
        return listed;
      },
      people: async () => {
        if (!this.#host.ready()) {
          throw unready();
        }
        return await this.people();
      },
      goesBy: async () => {
        if (!this.#host.ready()) {
          return undefined;
        }
        return (await this.#host.profile.get())?.personName;
      },
      gone: async () => {
        if (!this.#host.ready()) {
          throw unready();
        }
        return await this.gone();
      },
      person: async (given, flags) => {
        if (flags?.back === true) {
          throw putBackIsTheirs();
        }
        // A person they book for is taken away by them, in Personal Info, with their details: never by a command.
        if (given.op === "person_remove") {
          throw new CommandError({
            code: "not_allowed",
            message: "A person they book for is taken away by them, in Personal Info, with the details kept for them.",
            hint: "Tell them where; remove one of their details with its own id.",
          });
        }
        // What is kept is the normal form of what was stated (`normal`), so a compatibility form of a name can't be kept as another.
        const change = {
          ...given,
          person: {
            ...given.person,
            name: normal(given.person.name),
            ...(given.person.relation === undefined ? {} : { relation: normal(given.person.relation) }),
          },
        };
        await this.#nameKeptAsSaid(change, flags?.confirmed === true, said);
        // Judged in the write's own turn of the queue, on the list the write is made on: what is judged is what is kept.
        const outcome = await this.person(change, flags?.other === true ? { other: true } : {});
        this.#log("details.command", {
          op: change.op,
          ...(outcome.ok ? { outcome: outcome.same ? "same" : "done" } : { outcome: "refused", code: outcome.code }),
        });
        this.#unavailable(outcome);
        return outcome as PersonOutcome | Held | Near;
      },
      add: async (given, put, flags) => {
        if (flags?.back === true) {
          throw putBackIsTheirs();
        }
        const change = {
          ...given,
          person: {
            ...given.person,
            name: normal(given.person.name),
            ...(given.person.relation === undefined ? {} : { relation: normal(given.person.relation) }),
          },
        };
        const kept = normalChange(put);
        if (kept.op !== "put") {
          throw new CommandError({ code: "invalid_flag_value", message: "A detail kept for a person is a put." });
        }
        await this.#nameKeptAsSaid(change, flags?.confirmed === true, said);
        // Where the value came from is read first (`valueSource`): a value they typed or dictated is read in their words by code, one they were only shown is kept when the
        // check of a value they were shown finds that they saw it and asked to keep it, and one from nowhere is refused by the store's gate whatever the model says it is.
        const origin = await this.#turnOrigin(flags, said);
        // The whole write is judged before anything is kept: the person's name and the detail's value, every word beside them, every flag, and what the two do by default.
        // It is judged in the write's own turn of the queue, on the list the write is made on, so what is judged is what is kept.
        const added = await this.add(change, kept, work, origin);
        const { outcome } = added;
        this.#log("details.command", {
          op: "add",
          ...(outcome.ok ? { outcome: "same" in outcome && outcome.same ? "same" : "done" } : { outcome: "refused", code: outcome.code }),
        });
        this.#unavailable(added.outcome);
        return added as AddedFor;
      },
      change: async (given, flags) => {
        if (flags?.back === true) {
          throw putBackIsTheirs();
        }
        const change = normalChange(given);
        const origin = await this.#turnOrigin(flags, said);
        // Judged in the write's own turn of the queue, on the list the write is made on: what is judged is what is kept.
        const outcome = await this.change(change, work, origin);
        this.#log("details.command", {
          op: change.op,
          ...(outcome.ok ? { outcome: outcome.same ? "same" : "done" } : { outcome: "refused", code: outcome.code }),
        });
        this.#unavailable(outcome);
        return outcome as DetailOutcome | Held | Unnamed;
      },
    };
  }

  // The person's own words a command's value is read in: their own messages of the conversation. What they had in view (Sylo's message before, its question, a message they
  // quoted or replied to, a picture they sent) is kept apart, for it may be outside content Sylo relayed: a value only it holds is `lent` (`valueSource`), kept when they ask.
  async #theirWords(said: DetailsSaid): Promise<{
    readonly quotes: readonly string[];
    readonly spoken: readonly string[];
    readonly context: readonly string[];
    readonly pictured?: boolean;
    readonly dictated?: boolean;
  }> {
    const words = await said();
    return {
      quotes: (words?.own ?? []).map((message) => message.text),
      // A dictated message as speech writes a value: its own second reading, which a value is looked for in as in the message itself (`valueSource`).
      spoken: (words?.own ?? []).flatMap((message) => (message.spoken === undefined ? [] : [message.spoken])),
      // One definition of "in view": what was drawn, never a link's address or other markup (a quote is read as drawn here; the reply already is).
      context: [...(words?.previous ?? []), ...(words?.context ?? []).map(visibleText)],
      ...(words?.pictured === true ? { pictured: true } : {}),
      ...(words?.dictated === true ? { dictated: true } : {}),
    };
  }

  // The origin a turn's command writes from: its flags, and the person's own words and what they had in view for the value to be read in (`valueSource`).
  async #turnOrigin(flags: { readonly other?: boolean } | undefined, said: DetailsSaid): Promise<WriteOrigin> {
    return {
      turn: true,
      ...(flags?.other === true ? { other: true } : {}),
      ...(await this.#theirWords(said)),
    };
  }

  // A name is kept as the person said it. A new person's name that is not whole in what they said is a guess (a surname taken from a relative's, a fuller form), so it waits for
  // their word: `confirmed` says they accepted it whole, and then each word of it past what they said has to have been put to them in the question they answered.
  async #nameKeptAsSaid(change: PersonChange, confirmed: boolean, said: DetailsSaid): Promise<void> {
    if (change.op !== "person" || change.id !== undefined) {
      return;
    }
    const name = change.person.name;
    const words = await said();
    const own = (words?.own ?? []).map((message) => message.text);
    if (confirmed ? wordsSaid(name, own, words?.context ?? []) : nameAsSaid(name, own)) {
      return;
    }
    throw new CommandError({
      code: "invalid_flag_value",
      message: confirmed ? `Part of "${name}" was not said by them or put to them in the question they answered.` : `"${name}" is not a name they said.`,
      hint: confirmed
        ? "Keep the name as they said it, or ask them for the rest in a question that names it, and add --confirmed once they answer."
        : "Keep the name as they said it. If part of it is your guess, ask them first, and once they say or confirm the whole name in a message add --confirmed.",
    });
  }

  // A change that could not be kept at all is said so, in fixed words.
  #unavailable(outcome: { readonly ok: boolean; readonly code?: string }): void {
    if (!outcome.ok && (outcome.code === "unavailable" || outcome.code === "no_keys")) {
      throw new CommandError({
        code: "unavailable",
        message: "Nothing was saved: their details can't be kept right now.",
        hint: "Tell them it wasn't saved.",
      });
    }
  }

  // Checks in the spec's order and answers with the first code that holds. Whatever goes wrong otherwise is reported and answered `unavailable`.
  async #answer(
    socket: WebSocket,
    opId: string,
    op: "get" | DetailOpFrame["op"],
    run: () => Promise<
      | { readonly ok: true; readonly list: readonly Detail[]; readonly people: readonly BookFor[]; readonly id?: string }
      | { readonly ok: false; readonly code: DetailCode }
    >,
  ): Promise<void> {
    const answer = await this.#made(opId, run);
    this.#log("details.op", {
      op,
      outcome: answer.code === undefined ? "done" : "refused",
      ...(answer.code === undefined ? { details: answer.details.length } : { code: answer.code }),
    });
    this.#host.sendTo(socket, answer);
    // After the answer, so the device reads why before it is asked for a session.
    if (answer.code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #made(
    opId: string,
    run: () => Promise<
      | { readonly ok: true; readonly list: readonly Detail[]; readonly people: readonly BookFor[]; readonly id?: string }
      | { readonly ok: false; readonly code: DetailCode }
    >,
  ): Promise<DetailsFrame> {
    const refused = (code: DetailCode): DetailsFrame => ({ type: "details", opId, details: [], code });
    if (!this.#host.ready()) {
      return refused("no_keys");
    }
    if (!this.#host.allowance.take(this.#host.now())) {
      return refused("busy");
    }
    try {
      const outcome = await run();
      if (!outcome.ok) {
        return refused(outcome.code);
      }
      const made = detailsFrameSchema.safeParse({
        type: "details",
        opId,
        ...(outcome.id === undefined ? {} : { id: outcome.id }),
        details: orderedDetails(outcome.list, outcome.people),
        people: [...outcome.people],
      });
      return made.success ? made.data : refused("unavailable");
    } catch (error) {
      if (wantsKey(error)) {
        return refused("no_keys");
      }
      this.#host.failed(error);
      return refused("unavailable");
    }
  }
}

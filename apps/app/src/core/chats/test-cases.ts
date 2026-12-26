// For tests only: the cases of the chats spec that a device decides, `check_page`, `cut_for` and `may_seal`, each made by the calls that lead to it and with
// what must come of it written by hand. docs/specs/chats/v1.vectors.json holds the same cases as bytes, for any other implementation (vectors.test.ts).
import type { KnownLine, SyloCrypto } from "@sylo/crypto";
import type { TalkNumber } from "../people/talk-keys.ts";
import { nothing } from "./bytes.ts";
import type { ChatLines } from "./chat-log.ts";
import type { CutInputs, Device, LineSaid, LinesSaid, PageInputs, SealInputs, Step } from "./test-steps.ts";
import { made, type Person, type Row, World, without } from "./test-world.ts";

export interface DeviceCase {
  readonly id: string;
  readonly description: string;
  readonly operation: "check_page" | "cut_for" | "may_seal";
  readonly inputs: PageInputs | CutInputs | SealInputs;
  readonly expected: unknown;
}

interface Stands {
  readonly seq: number;
  readonly as: string;
  readonly line?: true;
  readonly gap?: true;
  readonly differs?: true;
}

const lineSaid = ({ id, statement, line }: KnownLine): LineSaid => ({
  id,
  ...(statement === null ? {} : { statement }),
  ...(line === undefined ? {} : { line }),
});
const linesSaid = ({ own, rotations, pins }: ChatLines): LinesSaid => ({ own: own.map(lineSaid), rotations, pins: pins.map(lineSaid) });

const log = (world: World, n = 1, to = world.entries.length): Step => ({ log: { n, entries: world.entries.slice(n - 1, to) } });
const newer = (world: World, from = 1, to = world.rows.length): Step => ({ newer: world.rows.slice(from - 1, to) });
const older = (world: World, from: number, to: number): Step => ({ older: world.rows.slice(from - 1, to) });
const lines = (known: ChatLines): Step => ({ lines: linesSaid(known) });
const words = (...seqs: readonly number[]): readonly Stands[] => seqs.map((seq) => ({ seq, as: "words" }));
const first = (person: Person): Uint8Array => person.line[0]?.id ?? nothing();
const place = (world: World, seq: number): { readonly seq: number; readonly run: Uint8Array } =>
  seq === 0 ? { seq, run: nothing() } : { seq, run: world.at(seq).run };
const entryAt = (world: World, n: number): { readonly n: number; readonly id: Uint8Array } => ({
  n,
  id: world.entryId(world.entries[n - 1] ?? nothing()),
});
const number = ({ card: { rotations, n } }: Person): TalkNumber => ({ rotations, n });

function device(world: World, steps: readonly Step[], known: ChatLines): Device {
  return { ...world.pair, lines: linesSaid(known), secrets: [...world.secrets], steps };
}

interface Page {
  readonly steps?: readonly Step[];
  readonly lines?: ChatLines;
  readonly spans?: readonly (readonly [number, number])[];
  readonly messages: readonly Stands[];
  /** Where these aren't the chat's own, all of it whole. */
  readonly newest?: number;
  readonly log?: number;
  readonly stand?: string;
}

interface Cut {
  readonly steps?: readonly Step[];
  readonly lines?: ChatLines;
  readonly card?: TalkNumber;
  readonly behind?: true;
  /** The number of the message the cut is at, on the chat's own chain. */
  readonly cut: number | "more";
}

interface Seal {
  readonly lines?: ChatLines;
  readonly set: Uint8Array;
  readonly by?: Person;
  readonly opens?: false;
  readonly epoch?: number;
  readonly records?: SealInputs["records"];
  readonly act: "seal" | "make";
}

const everything = (world: World): readonly Step[] => [log(world), newer(world)];

type Made = (core: SyloCrypto) => DeviceCase;

const page =
  (id: string, description: string, build: (world: World) => Page, begin = World.open): Made =>
  (core) => {
    const world = begin(core);
    const { steps, lines: known, spans, messages, newest, log: n, stand = "whole" } = build(world);
    const inputs = { ...device(world, steps ?? everything(world), known ?? world.lines), ...(spans === undefined ? {} : { spans }) };
    const expected = { messages, newest: place(world, newest ?? world.newest.seq), log: n ?? world.entries.length, stand };
    return { id: `page-${id}`, description, operation: "check_page", inputs, expected };
  };

const cut =
  (id: string, description: string, build: (world: World) => Cut): Made =>
  (core) => {
    const world = World.open(core);
    const { steps, lines: known, card, behind, cut: at } = build(world);
    const held = device(world, steps ?? everything(world), known ?? world.lines);
    const inputs = { ...held, card: card ?? number(world.me), ...(behind === undefined ? {} : { behind }) };
    return { id: `cut-${id}`, description, operation: "cut_for", inputs, expected: at === "more" ? { more: true } : { cut: place(world, at) } };
  };

const seal =
  (id: string, description: string, build: (world: World) => Seal): Made =>
  (core) => {
    const world = World.open(core);
    const { lines: known, set, by = world.me, opens = true, epoch = world.secrets.length, records = {}, act } = build(world);
    const inputs = { ...device(world, everything(world), known ?? world.lines), set, by: by.card.bytes, opens, epoch, records };
    return { id: `seal-${id}`, description, operation: "may_seal", inputs, expected: { act } };
  };

const PAGES: readonly Made[] = [
  // rule 21: what counts
  page("words", "Messages of both people under cards their lines bear out show their words", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    return { messages: words(1, 2) };
  }),
  page("log-behind", "A message whose row names a log entry the device hasn't got waits for it", (world) => {
    world.say(world.other, "One");
    world.other.nextCard();
    world.enter(world.other);
    world.say(world.other, "Two");
    return { steps: [log(world, 1, 2), newer(world)], messages: [...words(1), { seq: 2, as: "later" }], log: 2 };
  }),
  page("log-came", "The same message once the log's entry is there", (world) => {
    world.say(world.other, "One");
    world.other.nextCard();
    world.enter(world.other);
    world.say(world.other, "Two");
    return { steps: [log(world, 1, 2), newer(world), log(world, 3)], messages: words(1, 2) };
  }),
  page("cut-ahead", "While a later card's cut is past the newest message held, what was shown stays and what is new waits", (world) => {
    for (const each of ["One", "Two", "Three"]) {
      world.say(world.other, each);
    }
    world.other.nextCard();
    world.enter(world.other);
    return {
      steps: [log(world, 1, 2), newer(world, 1, 1), log(world, 3), newer(world, 2, 2)],
      messages: [...words(1), { seq: 2, as: "later" }],
      newest: 2,
    };
  }),
  page("cut-reached", "The same once the messages up to the cut are in", (world) => {
    for (const each of ["One", "Two", "Three"]) {
      world.say(world.other, each);
    }
    world.other.nextCard();
    world.enter(world.other);
    return { steps: [log(world, 1, 2), newer(world, 1, 1), log(world, 3), newer(world, 2, 2), newer(world, 3)], messages: words(1, 2, 3) };
  }),
  page("cut-leaves-out", "A cut that comes later leaves out a message that was shown", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two");
    const steps = everything(world);
    world.other.nextCard();
    world.enter(world.other, { cut: place(world, 1) });
    return { steps: [...steps, log(world, 3)], messages: [...words(1), { seq: 2, as: "unchecked" }] };
  }),
  page("own-cut-lowers", "A person's own entry puts its lower cut in the place of the one brought with the same card", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two");
    world.other.nextCard();
    world.enter(world.other, { by: world.me });
    const steps = everything(world);
    world.enter(world.other, { cut: place(world, 1) });
    return { steps: [...steps, log(world, 4)], messages: [...words(1), { seq: 2, as: "unchecked" }] };
  }),
  page("locked-out", "After a lock-out, what the phone locked out still signs doesn't count, and what the new card signs does", (world) => {
    world.say(world.other, "One");
    const thief = world.other.twin("Eve");
    world.other.lockOut();
    world.enter(world.other);
    world.renew();
    world.take(world.message(thief, "Two"), true);
    world.say(world.other, "Three");
    return { messages: [...words(1), { seq: 2, as: "unchecked" }, ...words(3)] };
  }),
  page("own-locked-out", "The same for the device's own person", (world) => {
    world.say(world.me, "One");
    const thief = world.me.twin("Eve");
    world.me.lockOut();
    world.enter(world.me, { other: first(world.other) });
    world.renew();
    world.take(world.message(thief, "Two"), true);
    world.say(world.me, "Three");
    return { lines: { ...world.lines, pins: [] }, messages: [...words(1), { seq: 2, as: "unchecked" }, ...words(3)] };
  }),

  // rule 23: what doesn't add up in the chain
  page("run-differs", "A running hash that doesn't go on from the one held: nothing more is taken", (world) => {
    world.say(world.me, "One");
    const two = world.say(world.other, "Two");
    const steps: Step[] = [log(world), newer(world, 1, 1), { newer: [{ ...two, run: made("another run") }] }];
    return { steps, messages: words(1), newest: 1, stand: "broken" };
  }),
  page("swapped", "Two messages in each other's place", (world) => {
    const [one, two] = [world.say(world.me, "One"), world.say(world.other, "Two")];
    const swapped: Row[] = [
      { ...two, seq: 1, run: one.run },
      { ...one, seq: 2, run: two.run },
    ];
    return { steps: [log(world), { newer: swapped }], messages: [], newest: 0, stand: "broken" };
  }),
  page("inserted", "A message put in between, with every running hash worked out again: it fails, and the others go on", (world) => {
    world.say(world.me, "One");
    const seen = { seq: 2, run: world.message(world.other, "Two").run };
    world.take(world.message(world.other, "Mine", { talk: made("another key") }), true);
    world.say(world.other, "Two", { seen: place(world, 1) });
    world.say(world.me, "Three", { seen });
    return { messages: [...words(1), { seq: 2, as: "unchecked" }, ...words(3), { seq: 4, as: "words", differs: true }] };
  }),
  page("hole", "Messages that begin past the next one wait until the ones between are read", (world) => {
    for (const each of ["One", "Two", "Three"]) {
      world.say(world.me, each);
    }
    return { steps: [log(world), newer(world, 1, 1), newer(world, 3)], messages: words(1), newest: 1 };
  }),
  page("newest-parted", "A place the chat's object gives that isn't on the device's own chain", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two");
    const now = { newest: { seq: 1, run: made("another run") }, log: world.log, gone: false };
    return { steps: [...everything(world), { now }], messages: words(1, 2), stand: "broken" };
  }),
  page("newest-lower", "A lower place that is on its chain changes nothing", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two");
    return { steps: [...everything(world), { now: { newest: place(world, 1), log: entryAt(world, 1), gone: false } }], messages: words(1, 2) };
  }),
  page("newest-page", "A new device takes the newest page: its first row gives the running hash alone, and is checked with the page before", (world) => {
    for (const each of ["One", "Two", "Three", "Four"]) {
      world.say(world.other, each);
    }
    return { steps: [log(world), newer(world, 2)], messages: words(3, 4) };
  }),
  page("older-page", "An older page that leads to the ones held", (world) => {
    for (const each of ["One", "Two", "Three", "Four"]) {
      world.say(world.other, each);
    }
    return { steps: [log(world), newer(world, 2), older(world, 1, 2)], messages: words(1, 2, 3, 4) };
  }),
  page("older-parted", "An older page that leads elsewhere", (world) => {
    for (const each of ["One", "Two", "Three", "Four"]) {
      world.say(world.other, each);
    }
    const parted = world.rows.slice(0, 2).map((row) => (row.seq === 1 ? { ...row, envelope: made("another", 64) } : row));
    return { steps: [log(world), newer(world, 2), { older: parted }], messages: words(3, 4), stand: "broken" };
  }),

  // rule 23: one message that doesn't add up
  page("signature", "A signature that fails hides that message alone", (world) => {
    world.say(world.other, "One");
    world.take(world.message(world.other, "Two", { talk: made("another key") }), true);
    world.say(world.other, "Three");
    return { messages: [...words(1), { seq: 2, as: "unchecked" }, ...words(3)] };
  }),
  page("log-number", "A signed log number below its row's, and one above it: neither counts, and the one after them does", (world) => {
    world.say(world.other, "One", { signed: entryAt(world, 1) });
    world.say(world.other, "Two", { signed: { n: 3, id: made("no entry") } });
    world.say(world.other, "Three");
    return { messages: [{ seq: 1, as: "unchecked" }, { seq: 2, as: "unchecked" }, ...words(3)] };
  }),
  page("log-id", "A signed log entry with its row's number and another id: a sender can't stop a chat with it", (world) => {
    world.say(world.other, "One", { signed: { n: 2, id: made("no entry") } });
    world.say(world.other, "Two");
    return { messages: [{ seq: 1, as: "unchecked" }, ...words(2)] };
  }),
  page("shut", "A message sealed under another secret than its epoch's", (world) => {
    world.say(world.other, "One", { secret: made("another secret") });
    world.say(world.other, "Two");
    return { messages: [{ seq: 1, as: "unchecked" }, ...words(2)] };
  }),
  page("unknown-form", "A message that opens, in a form this version doesn't know", (world) => {
    world.take(world.strange(world.other, "from a later version"));
    world.say(world.other, "Two");
    return { messages: [{ seq: 1, as: "unknown" }, ...words(2)] };
  }),
  page("seen-differs", "What its sender had seen isn't what this device has: the message shows", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two", { seen: { seq: 1, run: made("another run") } });
    return { messages: [...words(1), { seq: 2, as: "words", differs: true }] };
  }),
  page("count-hole", "A hole in the other person's counts", (world) => {
    world.say(world.other, "One");
    world.say(world.me, "Two");
    world.say(world.other, "Three", { count: 3 });
    return { messages: [...words(1, 2), { seq: 3, as: "words", gap: true }] };
  }),
  page("prev-differs", "A message that names another one before it", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two", { prev: made("another message") });
    return { messages: [...words(1), { seq: 2, as: "words", gap: true }] };
  }),
  page("first-missing", "The first message held that says it isn't its sender's first", (world) => {
    world.say(world.other, "Two", { count: 2, prev: made("another message") });
    return { messages: [{ seq: 1, as: "words", gap: true }] };
  }),
  page("envelope-gone", "An envelope that is gone with no removal, and the message after it", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two");
    world.forget(1);
    return { messages: [{ seq: 1, as: "missing" }, ...words(2)] };
  }),
  page("removed", "An envelope that is gone with its sender's removal", (world) => {
    const { id } = world.say(world.other, "One");
    world.say(world.other, "Two");
    world.forget(1, world.removal(world.other, id));
    return { messages: [{ seq: 1, as: "removed" }, ...words(2)] };
  }),
  page("removed-later", "A removal that comes for a message shown before", (world) => {
    const { id } = world.say(world.other, "One");
    const steps = everything(world);
    world.say(world.other, "Two");
    world.forget(1, world.removal(world.other, id));
    return { steps: [...steps, newer(world)], messages: [{ seq: 1, as: "removed" }, ...words(2)] };
  }),
  page("removal-of-another", "A removal the other person signed takes nothing back", (world) => {
    const { id } = world.say(world.other, "One");
    world.say(world.other, "Two");
    world.forget(1, world.removal(world.me, id));
    return { messages: [{ seq: 1, as: "missing" }, ...words(2)] };
  }),
  page("removal-early", "A removal signed with a card the log hasn't got yet takes the words back once that card's entry is there", (world) => {
    const { id } = world.say(world.other, "One");
    world.say(world.other, "Two");
    const steps = everything(world);
    world.other.nextCard();
    world.enter(world.other);
    world.forget(1, world.removal(world.other, id));
    return { steps: [...steps, newer(world), log(world, 3)], messages: [{ seq: 1, as: "removed" }, ...words(2)] };
  }),
  page("removal-early-waits", "The same removal before that entry is there takes nothing back", (world) => {
    const { id } = world.say(world.other, "One");
    world.say(world.other, "Two");
    const steps = everything(world);
    world.other.nextCard();
    world.enter(world.other);
    world.forget(1, world.removal(world.other, id));
    return { steps: [...steps, newer(world)], messages: words(1, 2), log: 2 };
  }),
  page("removal-early-closed", "The same for a message that wasn't opened yet: it is removed, and its words never show", (world) => {
    world.other.nextCard();
    world.enter(world.other);
    const { id } = world.say(world.other, "One");
    const steps = [log(world, 1, 2), newer(world)];
    world.other.nextCard();
    world.enter(world.other);
    world.forget(1, world.removal(world.other, id));
    return { steps: [...steps, newer(world), log(world, 3)], messages: [{ seq: 1, as: "removed" }] };
  }),
  page("gone-later", "An envelope that goes after its words were shown: they stay", (world) => {
    world.say(world.other, "One");
    const steps = everything(world);
    world.say(world.other, "Two");
    world.forget(1);
    return { steps: [...steps, newer(world)], messages: words(1, 2) };
  }),
  page("hidden-span", "The span that came while the two weren't linked: hidden, and nobody's message is missing after it", (world) => {
    for (const each of ["One", "Two", "Three", "Four"]) {
      world.say(world.other, each);
    }
    return { spans: [[1, 3]], messages: [...words(1), { seq: 2, as: "hidden" }, { seq: 3, as: "hidden" }, ...words(4)] };
  }),
  page("account-gone", "The gone mark over three messages of theirs that this device never had, with one they took back", (world) => {
    for (const each of ["One", "Two", "Three"]) {
      world.say(world.other, each);
    }
    const { id } = world.say(world.other, "Four");
    world.say(world.me, "Five");
    const removal = world.removal(world.other, id);
    const rows = world.rows.map((row) => (row.seq === 5 ? row : without(row, row.seq === 4 ? removal : undefined)));
    const gone = [1, 2, 3].map((seq) => ({ seq, as: "gone" }));
    return {
      steps: [log(world), { newer: rows }, { now: { newest: world.newest, log: world.log, gone: true } }],
      messages: [...gone, { seq: 4, as: "removed" }, ...words(5)],
    };
  }),

  // rules 21 and 23: the log and the lines
  page("two-entries", "Two entries with one number", (world) => {
    world.say(world.other, "One");
    const [another] = world.entry(world.other, { by: world.me, cut: { seq: 1, run: made("another run") } });
    const steps = [...everything(world), { log: { n: 2, entries: another === undefined ? [] : [another] } }];
    return { steps, messages: words(1), stand: "broken" };
  }),
  page("log-parted", "A log whose newest entry, as the chat's object names it, isn't the one held", (world) => {
    world.say(world.other, "One");
    const now = { newest: world.newest, log: { n: 2, id: made("another entry") }, gone: false };
    return { steps: [...everything(world), { now }], messages: words(1), stand: "broken" };
  }),
  page("entry-forged", "An entry whose signature fails", (world) => {
    world.say(world.other, "One");
    const steps = everything(world);
    world.other.nextCard();
    const forged = world.entry(world.other).map((entry) => entry.map((byte, at) => (at === 20 ? byte ^ 1 : byte)));
    return { steps: [...steps, { log: { n: 3, entries: forged } }], messages: words(1), stand: "broken" };
  }),
  page("entry-unknown", "An entry of a type this version doesn't know: the chat needs a newer one, and what was checked stays", (world) => {
    const { id } = world.say(world.other, "One");
    const steps = [...everything(world), { log: { n: 3, entries: [world.removal(world.other, id)] } }];
    return { steps, messages: words(1), stand: "update" };
  }),
  page("line-parted", "A log that parts from the statement the pin names", (world) => {
    const twin = world.other.twin("Eve");
    twin.restate();
    world.other.restate();
    world.enter(world.other);
    world.say(world.other, "One");
    return {
      steps: [newer(world), log(world)],
      lines: { ...world.lines, pins: [twin.known()] },
      messages: [{ seq: 1, as: "later" }],
      log: 2,
      stand: "broken",
    };
  }),
  page("pin-ahead", "A pin ahead of the log, with the statements between", (world) => {
    world.say(world.other, "One");
    world.other.restate();
    return { messages: words(1) };
  }),
  page("pin-ahead-stale", "A pin ahead of the log without them: nothing is taken in, and nothing new shows", (world) => {
    world.say(world.other, "One");
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    world.other.restate();
    return { lines: { ...world.lines, pins: [world.other.known(2, false)] }, messages: [{ seq: 1, as: "later" }], log: 0, stand: "stale" };
  }),
  page("pin-ahead-walked", "The same once the statements are here", (world) => {
    world.say(world.other, "One");
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    world.other.restate();
    const [stale, walked] = [{ ...world.lines, pins: [world.other.known(2, false)] }, world.lines];
    return { lines: stale, steps: [...everything(world), lines(walked), log(world)], messages: words(1) };
  }),
  page("pin-moves-parted", "A pin that moves to a statement at whose number a card in the log stands with another id", (world) => {
    world.say(world.other, "One");
    const thief = world.other.twin("Eve");
    thief.restate();
    thief.nextCard();
    world.enter(thief);
    world.take(world.message(thief, "Two"), true);
    const known = world.lines;
    world.other.restate();
    return {
      lines: known,
      steps: [...everything(world), lines(world.lines)],
      messages: [...words(1), { seq: 2, as: "unchecked", line: true }],
      stand: "broken",
    };
  }),
  page("pin-walks-past", "A pin that walks past such a number", (world) => {
    world.say(world.other, "One");
    const thief = world.other.twin("Eve");
    thief.restate();
    thief.nextCard();
    world.enter(thief);
    world.take(world.message(thief, "Two"), true);
    const known = world.lines;
    world.other.restate();
    world.other.restate();
    return {
      lines: known,
      steps: [...everything(world), lines(world.lines)],
      messages: [...words(1), { seq: 2, as: "unchecked", line: true }],
      stand: "broken",
    };
  }),
  page("contact-removed", "A new device after the contact was removed goes by what its own person's entry says of them", (world) => {
    world.say(world.other, "One");
    world.say(world.me, "Two");
    return { lines: { ...world.lines, pins: [] }, messages: words(1, 2) };
  }),
  page(
    "made-up-other",
    "A made-up beginning of the other person's before the true one",
    (world) => {
      const fake = world.other.twin("Eve");
      fake.startOver();
      world.enter(world.me, { other: first(world.other) });
      world.enter(fake);
      world.renew();
      world.take(world.message(fake, "One"), true);
      world.other.nextCard();
      world.other.nextCard();
      world.enter(world.other);
      world.say(world.other, "Two");
      return { messages: [{ seq: 1, as: "unchecked", line: true }, ...words(2)] };
    },
    (core) => new World(core),
  ),
  page(
    "made-up-both",
    "Made-up beginnings of both people's, the made-up other person then bringing the true line of the device's own",
    (world) => {
      const [fake, fakeOther] = [world.me.twin("Eve"), world.other.twin("Mallory")];
      fake.startOver();
      fakeOther.startOver();
      world.enter(fake, { other: first(fakeOther) });
      world.enter(fakeOther);
      world.renew();
      world.take(world.message(fake, "One"), true);
      world.take(world.message(fakeOther, "Two"), true);
      world.me.nextCard();
      world.me.nextCard();
      world.enter(world.me, { by: fakeOther });
      world.say(world.me, "Three");
      const unchecked = [1, 2].map((seq) => ({ seq, as: "unchecked", line: true as const }));
      return { lines: { ...world.lines, pins: [] }, messages: [...unchecked, ...words(3)] };
    },
    (core) => new World(core),
  ),
  page("made-up-last", "A made-up beginning as the log's last entry", (world) => {
    world.say(world.other, "One");
    const fake = world.other.twin("Eve");
    fake.startOver();
    world.enter(fake);
    world.take(world.message(fake, "Two"), true);
    return { messages: [...words(1), { seq: 2, as: "later" }], log: 2, stand: "waits" };
  }),
  page("made-up-run", "A made-up beginning over a run of entries, left out whole", (world) => {
    world.say(world.other, "One");
    const fake = world.other.twin("Eve");
    fake.startOver();
    fake.restate();
    world.enter(fake, { parts: 2 });
    return { messages: words(1), log: 2, stand: "waits" };
  }),
  page("started-over", "The other person's line started over, on a device that holds the pin before", (world) => {
    world.say(world.other, "One");
    const known = world.lines;
    world.other.startOver();
    world.enter(world.other);
    world.say(world.other, "Two");
    return { lines: known, messages: [...words(1), { seq: 2, as: "later" }], log: 2, stand: "waits" };
  }),
  page("started-over-new-device", "The same on a new device, which goes by its own person's entry", (world) => {
    world.say(world.other, "One");
    world.other.startOver();
    world.enter(world.other);
    world.say(world.other, "Two");
    return { lines: { ...world.lines, pins: [] }, messages: [...words(1), { seq: 2, as: "later" }], log: 2, stand: "waits" };
  }),
  page("linked-again", "The same once the two linked again: the pin before and the one now", (world) => {
    world.say(world.other, "One");
    const known = world.lines;
    const steps = everything(world);
    const was = world.other.known();
    world.other.startOver();
    world.enter(world.other);
    world.say(world.other, "Two");
    const linked = { ...world.lines, pins: [was, world.other.known()] };
    return { lines: known, steps: [...steps, log(world, 3), newer(world, 2), lines(linked), log(world, 3)], messages: words(1, 2) };
  }),
  page("linked-first", "The two linked again, and the log has no entry of the line the pin names yet", (world) => {
    world.say(world.other, "One");
    const was = world.other.known();
    world.other.startOver();
    return { lines: { ...world.lines, pins: [was, world.other.known()] }, messages: words(1), stand: "waits" };
  }),
  page("linked-first-new-pin", "The same with no earlier pin: nobody bears out the line the messages were written under", (world) => {
    world.say(world.other, "One");
    world.say(world.me, "Two");
    world.other.startOver();
    return { messages: [{ seq: 1, as: "unchecked", line: true }, ...words(2)], stand: "waits" };
  }),
  page("own-started-over", "The device's own person's line started over, on a new device of theirs", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    const was = world.me.known();
    world.me.startOver();
    world.enter(world.me, { other: first(world.other) });
    world.say(world.me, "Three");
    return { lines: { own: [was, world.me.known()], rotations: 0, pins: [] }, messages: words(1, 2, 3) };
  }),
];

const CUTS: readonly Made[] = [
  cut("newest", "The person's newest message, on a device that never had the chat", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.lockOut();
    return { steps: everything(world), cut: 1 };
  }),
  cut("none", "None of theirs: the reading ends at the place their entry before names, which is 0", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    return { cut: 0 };
  }),
  cut("more", "None of theirs on the page held, and an older one still to read", (world) => {
    for (const each of ["One", "Two", "Three"]) {
      world.say(world.other, each);
    }
    world.me.nextCard();
    return { steps: [log(world), newer(world, 2)], cut: "more" };
  }),
  cut("removed", "Their newest message was taken back: the one before it", (world) => {
    world.say(world.me, "One");
    const { id } = world.say(world.me, "Two");
    world.say(world.other, "Three");
    world.forget(2, world.removal(world.me, id));
    world.me.nextCard();
    return { cut: 1 };
  }),
  cut("envelope-gone", "The envelope of their newest message is gone with no removal: the chat's newest place", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two");
    world.say(world.other, "Three");
    world.forget(2);
    world.me.nextCard();
    return { cut: 3 };
  }),
  cut("unknown-form", "Their newest message is in a form this version doesn't know: the chat's newest place", (world) => {
    world.say(world.me, "One");
    world.take(world.strange(world.me, "from a later version"));
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 3 };
  }),
  cut("shut", "One that doesn't open, met before any that passes: the chat's newest place", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two", { secret: made("another secret") });
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 3 };
  }),
  cut("shut-brought", "The same with an entry brought with the same card: the place that one names", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two", { secret: made("another secret") });
    world.say(world.other, "Three");
    world.me.nextCard();
    world.enter(world.me, { by: world.other });
    world.say(world.other, "Four");
    return { cut: 3 };
  }),
  cut("shut-after", "One that doesn't open, met after one that passes: that one", (world) => {
    world.say(world.me, "One", { secret: made("another secret") });
    world.say(world.me, "Two");
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 2 };
  }),
  cut("own-card", "A newer one under the entry's own card is passed over", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 9, run: made("another run") } });
    world.say(world.me, "Three");
    return { cut: 1 };
  }),
  cut("fails", "One whose signature fails and one whose signed log number isn't its row's are passed over", (world) => {
    world.say(world.me, "One");
    world.take(world.message(world.me, "Two", { talk: made("another key") }), true);
    world.say(world.me, "Three", { signed: entryAt(world, 1) });
    world.me.nextCard();
    return { cut: 1 };
  }),
  cut("behind", "The object answered that cut with `behind`: the place the reading began at", (world) => {
    world.say(world.me, "One");
    world.take(world.message(world.me, "Two", { talk: made("another key") }), true);
    world.say(world.other, "Three");
    world.me.nextCard();
    return { behind: true, cut: 3 };
  }),
  cut("line-unknown", "Their newest message is under an earlier line that this device can't bear out: the chat's newest place", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.startOver();
    return { cut: 2 };
  }),
  cut("void", "One that a later card's cut leaves out is passed over, and that cut ends the reading", (world) => {
    world.say(world.me, "One");
    const thief = world.me.twin("Eve");
    world.me.nextCard();
    world.enter(world.me);
    world.take(world.message(thief, "Two"), true);
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 1 };
  }),
  cut("later-cut-ahead", "One for which a later cut is past the chat's newest message can't be judged: the chat's newest place", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 9, run: made("another run") } });
    world.me.nextCard();
    return { cut: 2 };
  }),
  cut("bound", "An entry with an earlier card, whoever wrote it, ends the reading where the chain has the running hash it names", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    world.enter(world.me, { by: world.other });
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 2 };
  }),
  cut("bound-elsewhere", "One that names another running hash is read past, to an older one that is on the chain", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    world.enter(world.me, { cut: place(world, 1) });
    world.say(world.other, "Three");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 3, run: made("another run") } });
    world.say(world.other, "Four");
    world.me.nextCard();
    return { cut: 1 };
  }),
  cut("bound-elsewhere-alone", "The same with no older one on the chain: down to the first message", (world) => {
    world.say(world.other, "One");
    world.say(world.other, "Two");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 2, run: made("another run") } });
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 0 };
  }),
  cut("bound-ahead", "An entry that names a place past the newest is read past, to their newest message under its card", (world) => {
    world.say(world.other, "One");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 9, run: made("another run") } });
    world.say(world.me, "Two");
    world.say(world.other, "Three");
    world.me.nextCard();
    return { cut: 2 };
  }),
  cut("brought-elsewhere", "An entry brought with the same card and another running hash hides no message: its place, by the device's own chain", (world) => {
    world.say(world.me, "One");
    world.say(world.me, "Two");
    world.me.nextCard();
    world.enter(world.me, { by: world.other, cut: { seq: 2, run: made("another run") } });
    world.say(world.other, "Three");
    return { cut: 2 };
  }),
  cut("message-meanwhile", "A message under the earlier card that came in after the first reading", (world) => {
    world.say(world.me, "One");
    const steps = everything(world);
    world.say(world.me, "Two");
    world.me.nextCard();
    return { steps: [...steps, newer(world, 2)], cut: 2 };
  }),
  cut("entry-meanwhile", "An entry brought with the same card that came in after it, and a message after that", (world) => {
    world.say(world.me, "One");
    world.say(world.other, "Two");
    const steps = everything(world);
    const thief = world.me.twin("Eve");
    world.me.nextCard();
    world.enter(world.me, { by: world.other });
    world.take(world.message(thief, "Three"), true);
    return { steps: [...steps, log(world, 3), newer(world, 3)], cut: 1 };
  }),
];

const SEALS: readonly Made[] = [
  seal("right", "The newest set, for each one's newest card", (world) => ({ set: world.set(1, world.me, [world.me, world.other]), act: "seal" })),
  seal("by-other", "The same when the other person made it", (world) => ({
    set: world.set(1, world.other, [world.me, world.other]),
    by: world.other,
    act: "seal",
  })),
  seal("shut", "One that doesn't open", (world) => ({ set: world.set(1, world.me, [world.me, world.other]), opens: false, act: "make" })),
  seal("lower-epoch", "One of a lower epoch than the device knew", (world) => ({
    set: world.set(1, world.me, [world.me, world.other]),
    epoch: 2,
    act: "make",
  })),
  seal("entry-since", "The old set beside a new entry", (world) => {
    const set = world.set(1, world.me, [world.me, world.other]);
    const by = world.me.twin("Ana before");
    world.other.nextCard();
    world.enter(world.other);
    return { set, by, act: "make" };
  }),
  seal("record-newer", "A newer card in the other person's record alone", (world) => ({
    set: world.set(1, world.me, [world.me, world.other]),
    records: { other: { rotations: 0, n: 2 } },
    act: "make",
  })),
  seal("own-record-newer", "A newer card in this device's own person's record alone", (world) => ({
    set: world.set(1, world.me, [world.me, world.other]),
    records: { mine: { rotations: 0, n: 2 } },
    act: "make",
  })),
  seal("by-earlier", "A set for the two newest cards that an earlier one signed", (world) => {
    const before = world.me.twin("Ana before");
    world.me.nextCard();
    world.enter(world.me);
    return { set: world.set(1, before, [world.me, world.other]), by: before, act: "make" };
  }),
  seal("past-pin", "A set for a card that the log alone has, past the pin", (world) => {
    const pins = [world.other.known()];
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    return { lines: { ...world.lines, pins }, set: world.set(1, world.me, [world.me, world.other]), act: "make" };
  }),
  seal("past-pin-asked", "The same once the person's record gave that card", (world) => {
    const pins = [world.other.known()];
    world.other.restate();
    world.other.nextCard();
    world.enter(world.other);
    const records = { other: number(world.other) };
    return { lines: { ...world.lines, pins }, set: world.set(1, world.me, [world.me, world.other]), records, act: "seal" };
  }),
  seal("line-unknown", "A set for a card on a line nobody vouched for", (world) => {
    const pins = [world.other.known()];
    const fake = world.other.twin("Eve");
    fake.startOver();
    world.enter(fake);
    world.other.nextCard();
    world.other.nextCard();
    world.enter(world.other);
    return { lines: { ...world.lines, pins }, set: world.set(1, world.me, [world.me, fake]), act: "make" };
  }),
];

/** The cases, in the order the file has them. The same core gives the same bytes every time. */
export const deviceCases = (core: SyloCrypto): readonly DeviceCase[] => [...PAGES, ...CUTS, ...SEALS].map((each) => each(core));

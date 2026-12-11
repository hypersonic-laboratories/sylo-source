// A routine's saved skills (client protocol, rules 114 and 841): a card names them by the hash of each body, the person's intent carries the same
// hashes in `ext.skills` signed in the background role, and the desk refuses an intent whose skills differ. Run against the real crypto core, so a
// core that rejected the extension would fail here.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { RoutineDesk } from "./routines.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const SOCKET = {} as WebSocket;
const work = { origin: "turn", id: "turn-1", thread: () => undefined, source: () => LEGACY_SOURCE } as const;
const FIRST = "11".repeat(32);
const SECOND = "22".repeat(32);
const SCHEDULE = { tz: "Europe/Lisbon", at: [420], days: [1, 2, 3, 4, 5] };

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

function hashBytes(hash: string): Uint8Array {
  return Uint8Array.from(hash.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

interface Rig {
  readonly person: TestPerson;
  readonly desk: RoutineDesk;
  readonly frames: ServerFrame[];
  readonly sent: ServerFrame[];
}

async function rig(storage: DurableObjectStorage): Promise<Rig> {
  const person = new TestPerson();
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const session = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(session.intent), bytes(session.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  const frames: ServerFrame[] = [];
  const sent: ServerFrame[] = [];
  const desk = new RoutineDesk({
    storage,
    log: () => undefined,
    keys,
    heads: async () => person.heads,
    now: () => Date.now(),
    ready: () => true,
    broadcast: (frame) => frames.push(frame),
    sendTo: (_socket, frame) => sent.push(frame),
    changed: () => undefined,
    register: async () => ({ ok: true }),
    say: async () => undefined,
    toRun: async () => false,
    toTurns: () => undefined,
    serialize: (task) => task(),
    wakeAt: () => undefined,
    failed: (error) => {
      throw error;
    },
  });
  return { person, desk, frames, sent };
}

const within = (run: (storage: DurableObjectStorage) => Promise<void>) =>
  runInDurableObject(syloStub(env, `routine-skills-${crypto.randomUUID()}`), (_instance, state) => run(state.storage));

function listed(desk: RoutineDesk) {
  const frame = desk.listFrame();
  if (frame.type !== "routines") {
    throw new Error("not the list");
  }
  return frame.routines;
}

function openCards(frames: readonly ServerFrame[]): RoutineCardFrame[] {
  return frames.flatMap((frame) => (frame.type === "card" && frame.kind === "routine" && frame.state === "open" ? [frame] : []));
}

async function draftWith(rigged: Rig, skills: readonly { name: string; hash: string }[] | undefined): Promise<RoutineCardFrame> {
  const before = openCards(rigged.frames).length;
  await rigged.desk.routinesFor(work).draft(
    {
      title: "Morning brief",
      instructions: "Weather and mail",
      schedule: SCHEDULE,
      scopes: ["core"],
      ...(skills === undefined ? {} : { skills }),
    },
    new AbortController().signal,
  );
  const card = openCards(rigged.frames)[before];
  if (card === undefined) {
    throw new Error("no card was opened");
  }
  return card;
}

const BOTH = [
  { name: "inbox-triage", hash: FIRST },
  { name: "weekly-review", hash: SECOND },
];

describe("a routine's skills", () => {
  it("opens a card naming them, takes an intent that signs the same ones, and lists the routine with them", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      const card = await draftWith(rigged, BOTH);
      expect(card.skills).toEqual(BOTH);
      const signed = rigged.person.routineIntent(card);
      await rigged.desk.intent(SOCKET, { type: "routine_intent", intent: signed.intent, cardId: card.cardId });
      expect(rigged.sent.filter((frame) => frame.type === "routine_refused")).toEqual([]);
      expect(listed(rigged.desk)).toEqual([expect.objectContaining({ routine: signed.routine, skills: BOTH })]);
    });
  });

  it("refuses an intent that signs other skills, fewer, more, in another order, none, or malformed ones", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      const card = await draftWith(rigged, BOTH);
      const first = hashBytes(FIRST);
      const second = hashBytes(SECOND);
      const attempts: Uint8Array[][] = [
        [first],
        [second, first],
        [first, second, hashBytes("33".repeat(32))],
        [first, first],
        [first, hashBytes("44".repeat(32))],
        [first, new Uint8Array(31)],
      ];
      const refusedFor = (intent: string) =>
        rigged.desk
          .intent(SOCKET, { type: "routine_intent", intent, cardId: card.cardId })
          .then(() => rigged.sent.filter((frame) => frame.type === "routine_refused").length);
      let refusals = 0;
      for (const skills of attempts) {
        const signed = rigged.person.routineIntent(card, { skills });
        refusals += 1;
        expect(await refusedFor(signed.intent)).toBe(refusals);
      }
      refusals += 1;
      expect(await refusedFor(rigged.person.routineIntent(card, { skills: "none" }).intent)).toBe(refusals);
      expect(rigged.sent.filter((frame) => frame.type === "routine_refused")).toEqual(
        Array.from({ length: refusals }, () => ({ type: "routine_refused", cardId: card.cardId, code: "wrong_routine" })),
      );
      // The card is still open: the right intent is taken.
      const signed = rigged.person.routineIntent(card);
      await rigged.desk.intent(SOCKET, { type: "routine_intent", intent: signed.intent, cardId: card.cardId });
      expect(rigged.sent.filter((frame) => frame.type === "routine_refused")).toHaveLength(refusals);
      expect(listed(rigged.desk)).toHaveLength(1);
    });
  });

  it("refuses an intent that signs skills a card without any did not name", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      const card = await draftWith(rigged, undefined);
      expect(card.skills).toBeUndefined();
      const signed = rigged.person.routineIntent(card, { skills: [hashBytes(FIRST)] });
      await rigged.desk.intent(SOCKET, { type: "routine_intent", intent: signed.intent, cardId: card.cardId });
      expect(rigged.sent).toEqual([{ type: "routine_refused", cardId: card.cardId, code: "wrong_routine" }]);
      expect(listed(rigged.desk)).toEqual([]);
    });
  });

  it("opens no card for skills that break the wire's rules, a list too long or a hash twice", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      const many = Array.from({ length: 9 }, (_, index) => ({ name: `skill-${index}`, hash: index.toString(16).repeat(64).slice(0, 64) }));
      await expect(draftWith(rigged, many)).rejects.toThrow("invalid_flag_value");
      await expect(draftWith(rigged, [BOTH[0] as never, { name: "again", hash: FIRST }])).rejects.toThrow("invalid_flag_value");
      expect(openCards(rigged.frames)).toEqual([]);
    });
  });

  it("keeps a routine's skills through a change that names none, and drops them for one that names an empty list", async () => {
    await within(async (storage) => {
      const rigged = await rig(storage);
      const card = await draftWith(rigged, BOTH);
      const signed = rigged.person.routineIntent(card);
      await rigged.desk.intent(SOCKET, { type: "routine_intent", intent: signed.intent, cardId: card.cardId });
      const changes = rigged.desk.routinesFor(work);
      const before = openCards(rigged.frames).length;
      await changes.change(signed.routine, { title: "Brief at eight" }, new AbortController().signal);
      const kept = openCards(rigged.frames)[before];
      expect(kept?.skills).toEqual(BOTH);
      const next = openCards(rigged.frames).length;
      await changes.change(signed.routine, { skills: [] }, new AbortController().signal);
      const dropped = openCards(rigged.frames)[next];
      expect(dropped).toBeDefined();
      expect(dropped?.skills).toBeUndefined();
    });
  });
});

// The person's details on your Sylo's side, in workerd over a plaintext store: kept with the profile, told to every connection after a change,
// answered on a device's connection, and changed by `sylo details` only in a conversation the person is in.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { DetailsBook } from "@sylo/cli/context";
import { type DetailChange, type DetailsFrame, parseValueGone } from "@sylo/protocol/client/details";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { Details, type DetailsAsk, type DetailsAsked, type DetailsSaid, type DetailsShown } from "./details.ts";
import { fold, normal, type StatedWrite, statedWrite, writtenIn } from "./details-stated.ts";
import type { LogEvent, LogFields } from "./log.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

/** A detail's id for a test: `d-` and ten letters, a new one for each `n`. */
function testId(n: number): string {
  return `d-aaaaaaaa${String.fromCharCode(97 + Math.floor(n / 26))}${String.fromCharCode(97 + (n % 26))}`;
}

const AT = Date.UTC(2026, 9, 23, 9);

interface Rig {
  readonly details: Details;
  readonly store: PlainStore;
  readonly sent: ServerFrame[];
  readonly told: ServerFrame[];
  readonly logs: { event: LogEvent; fields: LogFields }[];
  readonly flags: { ready: boolean; serialized: number; inQueue: boolean };
}

async function withRig<T>(name: string, run: (rig: Rig) => Promise<T>, named = true): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    if (named) {
      await store.profile.set({ name: "Qxwren", character: "hedgehog", at: AT });
    }
    const sent: ServerFrame[] = [];
    const told: ServerFrame[] = [];
    const logs: Rig["logs"] = [];
    const flags = { ready: true, serialized: 0, inQueue: false };
    let ids = 0;
    let people = 0;
    const details = new Details({
      profile: store.profile,
      ready: () => flags.ready,
      allowance: new Allowance(30),
      now: () => AT,
      serialize: async (task) => {
        flags.serialized += 1;
        flags.inQueue = true;
        try {
          return await task();
        } finally {
          flags.inQueue = false;
        }
      },
      sendTo: (_socket, frame) => void sent.push(frame),
      broadcast: (frame) => void told.push(frame),
      kept: () => undefined,
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      newId: () => testId(ids++),
      newPersonId: () => `p-aaaaaaaa${String.fromCharCode(97 + Math.floor(people / 26))}${String.fromCharCode(97 + (people++ % 26))}`,
      log: (event, fields) => void logs.push({ event, fields }),
    });
    return run({ details, store, sent, told, logs, flags });
  });
}

const SOCKET = {} as WebSocket;

/** The marks of kinds of detail (and of people), not those of values. */
const kindMarks = (gone: readonly { readonly key: string }[] | undefined) => (gone ?? []).filter((mark) => !mark.key.startsWith("v:"));

/** Runs `step` for each item one after another: every change takes its turn with the profile. */
async function inOrder<T, R>(items: readonly T[], step: (item: T, at: number) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (const [at, item] of items.entries()) {
    done.push(await step(item, at));
  }
  return done;
}
// The check of who asked on a turn that read nothing from outside: every write is theirs.
const clean = async (): Promise<boolean> => true;
/** The person's own typed messages, as a turn is told them. */
const typed = (...texts: string[]): { text: string; origin: "typed" }[] => texts.map((text) => ({ text, origin: "typed" }));
// The names these tests keep, said in the turn's messages: a name is kept as the person said it.
const said: DetailsSaid = async () => ({
  own: typed("Dan Reyes, Dan, Maria Lopez, Maria, Maya, Mia, Nico, Priya Kapoor, Priya Nair, Priya, Sam Lee, Sam, Linda Reyes, Dan Reyes"),
  context: [],
  answered: [],
});

/**
 * `Details.book` whose writes are of values the person said ("my email is x" among their own words): these tests are of the store's other rules (what they took out,
 * whose it is, how many), and the provenance rule has its own tests ("keeps a value only from where it came").
 */
function booked(details: Details, mayChange: () => boolean, work: Parameters<Details["book"]>[1], asked: DetailsAsked, words: DetailsSaid): DetailsBook {
  const wording = (change: DetailChange) => (change.op === "put" ? `my ${change.detail.type} is ${change.detail.value}` : undefined);
  return {
    ...details.book(mayChange, work, asked, words),
    change: (change, flags) => {
      const named = wording(change);
      const withNamed: DetailsSaid = async () => {
        const heard = await words();
        return {
          own: [...(heard?.own ?? []), ...(named === undefined ? [] : typed(named))],
          context: heard?.context ?? [],
          answered: heard?.answered ?? [],
          ...(heard?.previous === undefined ? {} : { previous: heard.previous }),
        };
      };
      return details.book(mayChange, work, asked, withNamed).change(change, flags);
    },
    add: (person, put, flags) => {
      const named = wording(put);
      const withNamed: DetailsSaid = async () => {
        const heard = await words();
        return {
          own: [...(heard?.own ?? []), ...(named === undefined ? [] : typed(named))],
          context: heard?.context ?? [],
          answered: heard?.answered ?? [],
          ...(heard?.previous === undefined ? {} : { previous: heard.previous }),
        };
      };
      return details.book(mayChange, work, asked, withNamed).add(person, put, flags);
    },
  };
}

/** `Details.changeInTurn` with the words that name the value as the person's own, as the sweep gives them, for the tests of the store's other rules (see `booked`). */
function inTurn(details: Details, change: DetailChange) {
  return details.changeInTurn(
    change,
    change.op === "put" ? { says: `my ${change.detail.type} is`, quotes: [`my ${change.detail.type} is ${change.detail.value}`] } : {},
  );
}

describe("a value is kept only from where it came, whoever writes it", () => {
  const billText = "Here is my CityPower bill: account number 5540 8821 03, service address 12 Elm Street, Toronto ON M4B 1B3.";
  const account = { op: "put", detail: { type: "id", value: "5540 8821 03", label: "CityPower" } } as const;
  const address = { op: "put", detail: { type: "address", value: "12 Elm Street, Toronto ON M4B 1B3", label: "Home" } } as const;
  const passportOf = (value: string) => ({ op: "put", detail: { type: "id", value, label: "Passport" } }) as const;
  const bill: DetailsSaid = async () => ({ own: typed(billText), context: [], answered: [] });
  /** The check of a value they were shown, recording each ask it is shown and answering `answer`. */
  const shownBy = (answer: boolean, seen: DetailsAsk[]): DetailsShown => {
    return async (ask) => {
      seen.push(ask);
      return answer;
    };
  };

  it("holds the turn's command to where its value came from: their own words, whatever words it gives", async () => {
    await withRig("details-names-turn", async (rig) => {
      const book = rig.details.book(() => true, undefined, clean, bill);
      expect(await book.change(address)).toMatchObject({ ok: true });
      expect(await book.change(account)).toMatchObject({ ok: true });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.type).sort()).toEqual(["address", "id"]);
      // a value nobody said and nobody showed is refused, with no way to name it in: the old `--says "the"` kept a passport number said by nobody
      expect(await book.change(passportOf("X1234567"))).toMatchObject({ ok: false, code: "unnamed", why: "nowhere" });
      expect(await book.change(passportOf("X1234567"), { other: true })).toMatchObject({ ok: false, code: "unnamed", why: "nowhere" });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.type).sort()).toEqual(["address", "id"]);
    });
  });

  it("reads a bare answer by the person's own words: the value in them is theirs, whatever it answers", async () => {
    await withRig("details-names-answer", async (rig) => {
      const answered: DetailsSaid = async () => ({ own: typed("ZX4829163"), context: ["What is your passport number?"], answered: [] });
      expect(await rig.details.book(() => true, undefined, clean, answered).change(passportOf("ZX4829163"))).toMatchObject({ ok: true });
      const previous: DetailsSaid = async () => ({ own: typed("Q7654321"), context: [], answered: [], previous: ["Send me your licence number."] });
      expect(await rig.details.book(() => true, undefined, clean, previous).change(passportOf("Q7654321"))).toMatchObject({ ok: true });
    });
  });

  it("reads their messages of the conversation together: the value in one message and what it is in another", async () => {
    await withRig("details-names-split", async (rig) => {
      const split: DetailsSaid = async () => ({ own: typed("my passport number is", "ZX4829163"), context: [], answered: [] });
      expect(await rig.details.book(() => true, undefined, clean, split).change(passportOf("ZX4829163"))).toMatchObject({ ok: true });
    });
  });

  it("with no gates keeps a shown value whatever the check says, in work that is not a turn of theirs, and one nobody stated after outside content", async () => {
    await withRig("details-names-free", async (rig) => {
      const relayed = "Your CityPower bill: account number 441022917, 52 due 12 Nov.";
      const relayedAccount = { op: "put", detail: { type: "id", value: "441022917", label: "CityPower account number" } } as const;
      const heard: DetailsSaid = async () => ({ own: typed("thanks, save that"), context: [relayed], answered: [], previous: [relayed] });
      const outside = async (): Promise<boolean> => false;
      const free = rig.details.book(
        () => false,
        undefined,
        outside,
        heard,
        async () => false,
      );
      expect(await free.change(relayedAccount)).toMatchObject({ ok: true });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.value)).toEqual(["441022917"]);
    });
  });

  it("refuses a number whose length its country code cannot have on every path, and never adds a country code to one they typed without, with no model asked", async () => {
    await withRig("details-phone-length", async (rig) => {
      const seen: DetailsAsk[] = [];
      const kept = (value: string) => ({ op: "put", detail: { type: "phone", value, label: "Mobile" } }) as const;
      const typedNational: DetailsSaid = async () => ({ own: typed("my number is 0412 345 678"), context: [], answered: [] });
      const book = rig.details.book(() => true, undefined, clean, typedNational, shownBy(true, seen));
      // typed nationally and kept under a country they did not write (+44 and +33 both fit by length): nowhere in what they said
      expect(await book.change(kept("+44 412 345 678"))).toMatchObject({ ok: false, code: "unnamed", why: "nowhere" });
      expect(await book.change(kept("+33 412 345 678"))).toMatchObject({ ok: false, code: "unnamed", why: "nowhere" });
      expect(seen).toEqual([]);
      expect((await rig.store.profile.get())?.details).toBeUndefined();
      // as they wrote it, it is kept
      expect(await book.change(kept("0412 345 678"))).toMatchObject({ ok: true });
      // with the code written in the same message it is theirs under that code
      const writtenCode: DetailsSaid = async () => ({ own: typed("I'm in Australia (+61). My number is 0412 345 678"), context: [], answered: [] });
      expect(await rig.details.book(() => true, undefined, clean, writtenCode, shownBy(true, seen)).change(kept("+61 412 345 678"))).toMatchObject({
        ok: true,
      });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.value)).toEqual(["0412 345 678", "+61 412 345 678"]);
      // a number of an impossible length is refused on the shown path too, with no model asked
      seen.length = 0;
      const shown: DetailsSaid = async () => ({ own: typed("save that"), context: [], answered: [], previous: ["Call +1 415 555 010"] });
      expect(await rig.details.book(() => true, undefined, clean, shown, shownBy(true, seen)).change(kept("+1 415 555 010"))).toMatchObject({
        ok: false,
        why: "number",
      });
      expect(seen).toEqual([]);
    });
  });

  it("refuses a value typed other from any writer but the person in the app", async () => {
    await withRig("details-names-other", async (rig) => {
      const other = { op: "put", detail: { type: "other", value: "5540 8821 03", label: "CityPower" } } as const;
      const book = rig.details.book(() => true, undefined, clean, bill);
      expect(await book.change(other)).toMatchObject({ ok: false, code: "unnamed", why: "other" });
      expect(await rig.details.changeInTurn(other, { says: "account number", quotes: [billText] })).toMatchObject({ ok: false, code: "unnamed", why: "other" });
      expect(await rig.details.change(other, undefined, { says: "account number", quotes: [billText] })).toMatchObject({
        ok: false,
        code: "unnamed",
        why: "other",
      });
      expect((await rig.store.profile.get())?.details).toBeUndefined();
      // the person's own choice in the app is theirs
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: other.detail });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.type)).toEqual(["other"]);
    });
  });

  it("holds the sweep, an import and the move from notes to words: a write that says nothing keeps only a birthday or a name", async () => {
    await withRig("details-names-sweep", async (rig) => {
      expect(await rig.details.changeInTurn(account)).toMatchObject({ ok: false, code: "unnamed" });
      expect(await rig.details.changeInTurn(address, { quotes: [billText] })).toMatchObject({ ok: false, code: "unnamed" });
      expect(await rig.details.changeInTurn(account, { says: "account number", quotes: ["my account is 1"] })).toMatchObject({ ok: false, code: "unnamed" });
      // the words of a message that does not hold the value, or a short word of one that does not name it, keep nothing
      expect(await rig.details.changeInTurn(passportOf("X1234567"), { says: "the", quotes: ["the weather is fine"] })).toMatchObject({
        ok: false,
        code: "unnamed",
      });
      expect(await rig.details.changeInTurn({ op: "put", detail: { type: "birthday", value: "1990-05-03" } })).toMatchObject({ ok: true });
      expect(await rig.details.changeInTurn(address, { says: "service address", quotes: [billText] })).toMatchObject({ ok: true });
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.type).sort()).toEqual(["address", "birthday"]);
    });
  });
});

describe("the person's details", () => {
  it("keeps a device's change with the profile, answers it and tells every connection, logging no value", async () => {
    await withRig("details-1", async (rig) => {
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: { type: "email", value: "ana@example.com", label: "Personal" } });
      const answer = rig.sent[0] as DetailsFrame;
      expect(answer.opId).toBe("o1");
      expect(answer.details.map((detail) => [detail.value, detail.primary])).toEqual([["ana@example.com", true]]);
      expect((rig.told[0] as DetailsFrame).details).toEqual(answer.details);
      expect((await rig.store.profile.get())?.details).toEqual(answer.details);
      expect((await rig.store.profile.get())?.name).toBe("Qxwren");
      expect(JSON.stringify(rig.logs)).not.toContain("ana@");
    });
  });

  it("refuses a card's number, and answers no_keys without keys", async () => {
    await withRig("details-2", async (rig) => {
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: { type: "id", value: "4111 1111 1111 1111", label: "Card" } });
      expect(rig.sent[0]).toMatchObject({ opId: "o1", code: "card", details: [] });
      rig.flags.ready = false;
      await rig.details.get(SOCKET, { type: "details_get", opId: "o2" });
      expect(rig.sent[1]).toMatchObject({ opId: "o2", code: "no_keys" });
      expect(rig.told).toHaveLength(0);
    });
  });

  it("lists them for a task's line of kinds only while they can be read", async () => {
    await withRig("details-listed", async (rig) => {
      expect(await rig.details.listIfReady()).toEqual([]);
      await booked(rig.details, () => true, undefined, clean, said).change({ op: "put", detail: { type: "phone", value: "+44 7700 900123", label: "Mobile" } });
      expect(await rig.details.listIfReady()).toHaveLength(1);
      rig.flags.ready = false;
      expect(await rig.details.listIfReady()).toBeUndefined();
    });
  });

  it("keeps a detail from inside a turn's own step without waiting its place in the queue (a sweep or an import is already in it), and the same one", async () => {
    await withRig("details-in-turn", async (rig) => {
      const book = rig.details;
      const made = await inTurn(book, { op: "put", detail: { type: "birthday", value: "1990-05-03" } });
      expect(made).toMatchObject({ ok: true, same: false });
      expect(rig.flags.serialized).toBe(0);
      expect(await inTurn(book, { op: "put", detail: { type: "birthday", value: "1990-05-03" } })).toMatchObject({ ok: true, same: true });
      expect(rig.told).toHaveLength(1);
      await book.change({ op: "put", detail: { type: "email", value: "ana@example.com" } }, undefined, {
        says: "my email is",
        quotes: ["my email is ana@example.com"],
      });
      expect(rig.flags.serialized).toBe(1);
      rig.flags.ready = false;
      await expect(inTurn(book, { op: "put", detail: { type: "email", value: "bo@example.com" } })).resolves.toMatchObject({ ok: false });
    });
  });

  it("never takes a person they book for away by a command: that is the person's, in Personal Info", async () => {
    await withRig("details-3b", async (rig) => {
      const book = booked(rig.details, () => true, undefined, clean, said);
      const made = await book.person({ op: "person", person: { name: "Mia", relation: "daughter" } });
      const id = made.ok ? made.id : "";
      await expect(book.person({ op: "person_remove", id })).rejects.toMatchObject({ error: { code: "not_allowed" } });
      expect((await book.people()).map((person) => person.name)).toEqual(["Mia"]);
    });
  });

  it("tells every connection a receipt of what a turn's command did, naming the turn and no value, and none for a device's change", async () => {
    await withRig("details-5", async (rig) => {
      const book = booked(rig.details, () => true, { turn: "t1", thread: () => "th1", seq: () => 4 }, clean, said);
      await book.change({ op: "put", detail: { type: "address", value: "1 Example Street", label: "Home" } });
      await book.change({ op: "put", detail: { type: "address", value: "1 Example Street", label: "Work" } });
      const kept = (rig.told[0] as DetailsFrame).receipt;
      expect(kept).toMatchObject({ change: "kept", type: "address", turn: "t1", thread: "th1", seq: 4 });
      expect((rig.told[1] as DetailsFrame).receipt).toMatchObject({ change: "same", id: kept?.id });
      expect((rig.told[1] as DetailsFrame).details[0]?.label).toBe("Home");
      await book.change({ op: "remove", id: kept?.id as string });
      expect((rig.told[2] as DetailsFrame).receipt).toMatchObject({ change: "removed", type: "address", id: kept?.id });
      expect(JSON.stringify(rig.told.map((frame) => (frame as DetailsFrame).receipt))).not.toContain("Example");
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: { type: "email", value: "ana@example.com" } });
      expect((rig.told[3] as DetailsFrame).receipt).toBeUndefined();
      // a refused command pushes nothing, and a change made without a turn's work (the move from notes) carries no receipt
      const before = rig.told.length;
      await expect(book.change({ op: "put", detail: { type: "email", value: "not an email" } })).resolves.toMatchObject({ ok: false, code: "invalid" });
      await expect(book.change({ op: "put", detail: { type: "id", value: "4111 1111 1111 1111", label: "Number" } })).resolves.toMatchObject({
        ok: false,
        code: "card",
      });
      expect(rig.told).toHaveLength(before);
      await booked(rig.details, () => true, undefined, clean, said).change({
        op: "put",
        detail: { type: "id", value: "TT123456", label: "Known Traveler Number" },
      });
      expect((rig.told.at(-1) as DetailsFrame).receipt).toBeUndefined();
    });
  });

  it("keeps the people they book for with the profile, tells every connection, and keeps a person's detail apart from the person's own", async () => {
    await withRig("details-people", async (rig) => {
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "person", person: { name: "Mia", relation: "daughter", page: "person/mia" } });
      const answer = rig.sent[0] as DetailsFrame;
      expect(answer).toMatchObject({ opId: "o1", id: "p-aaaaaaaaaa", people: [{ name: "Mia", relation: "daughter" }] });
      expect((rig.told[0] as DetailsFrame).people).toEqual(answer.people);
      await rig.details.op(SOCKET, {
        type: "detail_op",
        opId: "o2",
        op: "put",
        detail: { type: "id", value: "P7654321", label: "Passport", for: "p-aaaaaaaaaa" },
      });
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", detail: { type: "email", value: "ana@example.com" } });
      const profile = await rig.store.profile.get();
      expect(profile?.people?.map((person) => person.name)).toEqual(["Mia"]);
      expect(profile?.details?.map((detail) => [detail.value, detail.for])).toEqual([
        ["P7654321", "p-aaaaaaaaaa"],
        ["ana@example.com", undefined],
      ]);
      // every list that follows carries the people, own details first
      const last = rig.told.at(-1) as DetailsFrame;
      expect(last.people).toHaveLength(1);
      expect(last.details.map((detail) => detail.for)).toEqual([undefined, "p-aaaaaaaaaa"]);
      expect(JSON.stringify(rig.logs)).not.toContain("Mia");
      expect(JSON.stringify(rig.logs)).not.toContain("P7654321");
      // a get answers with the people too
      await rig.details.get(SOCKET, { type: "details_get", opId: "o4" });
      expect((rig.sent.at(-1) as DetailsFrame).people).toHaveLength(1);
      // a detail for someone they do not book for is refused, and taking the person away takes their detail with them
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o5", op: "put", detail: { type: "email", value: "x@example.com", for: "p-zzzzzzzzzz" } });
      expect(rig.sent.at(-1)).toMatchObject({ opId: "o5", code: "unknown" });
      await rig.details.op(SOCKET, { type: "detail_op", opId: "o6", op: "person_remove", id: "p-aaaaaaaaaa" });
      expect((await rig.store.profile.get())?.people).toBeUndefined();
      expect((await rig.store.profile.get())?.details?.map((detail) => detail.value)).toEqual(["ana@example.com"]);
    });
  });

  it("reads the names the person gave of themselves, never one kept for someone they book for", async () => {
    await withRig("details-own-names", async (rig) => {
      const book = booked(rig.details, () => true, undefined, clean, said);
      expect(await rig.details.ownNamesIfReady()).toEqual([]);
      const made = await book.person({ op: "person", person: { name: "Maya" } });
      const id = made.ok ? made.id : "";
      await book.change({ op: "put", detail: { type: "name", value: "Daniel Okafor", label: "Legal" } });
      await book.change({ op: "put", detail: { type: "name", value: "Maya Okafor", label: "Legal", for: id } });
      await book.change({ op: "put", detail: { type: "birthday", value: "1990-05-03" } });
      expect(await rig.details.ownNamesIfReady()).toEqual(["Daniel Okafor"]);
      rig.flags.ready = false;
      expect(await rig.details.ownNamesIfReady()).toBeUndefined();
    });
  });

  it("names whose detail a receipt is about by the person's id, and lets a task's line read the people only while they can be read", async () => {
    await withRig("details-people-receipt", async (rig) => {
      const book = booked(rig.details, () => true, { turn: "t1", thread: () => "th1", seq: () => 4 }, clean, said);
      const made = await book.person({ op: "person", person: { name: "Mia" } });
      expect(made).toMatchObject({ ok: true, same: false });
      const id = made.ok ? made.id : "";
      await book.change({ op: "put", detail: { type: "birthday", value: "2016-04-02", for: id } });
      expect((rig.told.at(-1) as DetailsFrame).receipt).toMatchObject({ change: "kept", type: "birthday", for: id });
      expect(JSON.stringify((rig.told.at(-1) as DetailsFrame).receipt)).not.toContain("2016");
      expect(await book.people()).toHaveLength(1);
      expect(await rig.details.peopleIfReady()).toHaveLength(1);
      rig.flags.ready = false;
      expect(await rig.details.peopleIfReady()).toBeUndefined();
      await expect(book.people()).rejects.toBeInstanceOf(CommandError);
      await expect(booked(rig.details, () => false, undefined, clean, said).person({ op: "person", person: { name: "Nico" } })).rejects.toBeInstanceOf(
        CommandError,
      );
    });
  });

  describe("what the person took out of Personal Info", () => {
    const passport = { type: "id", value: "P7654321", label: "Passport" } as const;

    it("is held by the store against every writer that is not the person: a command, the sweep, an import, whatever its value", async () => {
      await withRig("details-gone-store", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        const made = await book.change({ op: "put", detail: passport });
        const id = made.ok ? made.id : "";
        // the person takes it out in the app: the mark holds the kind and no number
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "remove", id });
        const profile = await rig.store.profile.get();
        expect(kindMarks(profile?.gone)).toEqual([{ key: "d::document", what: "Passport", at: AT }]);
        expect(JSON.stringify(profile)).not.toContain("P7654321");
        // a command, the memory sweep and an import all meet it, with the same value or another
        for (const value of ["P7654321", "Q1111111"]) {
          const put = { op: "put", detail: { ...passport, value } } as const;
          expect(await book.change(put)).toMatchObject({ ok: false, code: "taken_out", what: "Passport" });
          expect(await inTurn(rig.details, put)).toMatchObject({ ok: false, code: "taken_out" });
          expect(await rig.details.change(put, undefined, { says: "my id is", quotes: [`my id is ${value}`] })).toMatchObject({ ok: false, code: "taken_out" });
        }
        expect((await rig.store.profile.get())?.details).toBeUndefined();
        // a licence is a document too: the store names what was taken out and the writer decides, with --other for a different one
        const licence = { op: "put", detail: { ...passport, value: "L1111111", label: "Licence" } } as const;
        expect(await inTurn(rig.details, licence)).toMatchObject({ ok: false, code: "taken_out", what: "Passport" });
        expect(await book.change(licence, { other: true })).toMatchObject({ ok: true });
        expect(kindMarks((await rig.store.profile.get())?.gone)).toHaveLength(1);
        // the person, in the app, keeps it again: that write is never held, and it is kept, but no put clears the mark (the store cannot tell which passport a
        // put is), so the sweep and an import stay held off that kind, and a --back or --other write of the command still passes
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "put", detail: passport });
        expect((rig.sent.at(-1) as DetailsFrame).code).toBeUndefined();
        expect((await rig.store.profile.get())?.details?.map((detail) => detail.value)).toContain("P7654321");
        expect(kindMarks((await rig.store.profile.get())?.gone)).toEqual([{ key: "d::document", what: "Passport", at: AT }]);
        const another = { op: "put", detail: { ...passport, value: "Q2222222" } } as const;
        expect(await inTurn(rig.details, another)).toMatchObject({ ok: false, code: "taken_out" });
        expect(await rig.details.change(another, undefined, { says: "my id is", quotes: ["my id is Q2222222"] })).toMatchObject({
          ok: false,
          code: "taken_out",
        });
        // and a replacement the person adds in the app (a library card, another kind of document) leaves it held too
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", detail: { type: "other", value: "LIB-998877", label: "Library card" } });
        expect((rig.sent.at(-1) as DetailsFrame).code).toBeUndefined();
        expect(kindMarks((await rig.store.profile.get())?.gone)).toHaveLength(1);
        expect(await inTurn(rig.details, another)).toMatchObject({ ok: false, code: "taken_out" });
      });
    });

    // A book whose check of who asked answers `answer.yes`, and records what each write asked.
    const asking = (rig: Rig, answer: { yes: boolean }) => {
      const asks: { action: string; fields: Record<string, string> }[] = [];
      const book = booked(
        rig.details,
        () => true,
        undefined,
        async (ask) => {
          asks.push({
            action: ask.action,
            fields: Object.fromEntries(ask.fields.map((field) => [field.name.toLowerCase(), field.value])),
          });
          return answer.yes;
        },
        said,
      );
      return { book, asks };
    };

    it("holds a person they took out against a command, and --back is refused in every turn: they bring them back in Personal Info", async () => {
      await withRig("details-gone-person", async (rig) => {
        const answer = { yes: true };
        const { book, asks } = asking(rig, answer);
        const made = await book.person({ op: "person", person: { name: "Dan Reyes", relation: "brother" } });
        const id = made.ok ? made.id : "";
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "person_remove", id });
        expect((await rig.store.profile.get())?.gone?.map((mark) => mark.what)).toEqual(["Dan Reyes"]);
        expect(await book.person({ op: "person", person: { name: "dan reyes" } })).toMatchObject({ ok: false, code: "taken_out", what: "Dan Reyes" });
        // `--back` is a command's put-back, refused whatever the work read and whatever its check says, before anything asks: a message that only mentions him is no ask
        for (const yes of [false, true]) {
          answer.yes = yes;
          asks.length = 0;
          await expect(book.person({ op: "person", person: { name: "Dan Reyes" } }, { back: true })).rejects.toMatchObject({ error: { code: "not_allowed" } });
          expect(asks).toEqual([]);
          expect(await book.people()).toEqual([]);
        }
        // the person puts him back in Personal Info, which clears the mark
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "person", person: { name: "Dan Reyes" } });
        expect((await rig.store.profile.get())?.gone).toBeUndefined();
      });
    });

    it("holds a person by a name that is only near the one they took out, until the writer says --other (a name said whole is not let through by --other), or the person puts it back", async () => {
      await withRig("details-gone-person-near", async (rig) => {
        const { book } = asking(rig, { yes: true });
        const made = await book.person({ op: "person", person: { name: "Dan Reyes", relation: "brother" } });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "person_remove", id: made.ok ? made.id : "" });
        // "Dan" after a removed "Dan Reyes", and "Dan Reyes" after a removed "Dan", are held by the same near rule that holds a kept person
        expect(await book.person({ op: "person", person: { name: "Dan", relation: "brother" } })).toMatchObject({
          ok: false,
          code: "taken_out",
          what: "Dan Reyes",
        });
        expect(await inTurn(rig.details, { op: "put", detail: { type: "birthday", value: "1990-01-01" } })).toMatchObject({ ok: true });
        // another Dan, said so: let through, and the mark of the one they took out stays
        expect(await book.person({ op: "person", person: { name: "Dan", relation: "colleague" } }, { other: true })).toMatchObject({ ok: true, same: false });
        expect((await rig.store.profile.get())?.gone?.map((mark) => mark.what)).toEqual(["Dan Reyes"]);
        // the same name is not "someone else": only their word brings it back
        expect(await book.person({ op: "person", person: { name: "Dan Reyes" } }, { other: true })).toMatchObject({ ok: false, code: "taken_out" });
        // a command's --back brings neither back
        await expect(book.person({ op: "person", person: { name: "Dan Reyes" } }, { back: true })).rejects.toMatchObject({ error: { code: "not_allowed" } });
        // the person putting the shorter form back clears the mark it met
        await rig.details.op(SOCKET, {
          type: "detail_op",
          opId: "o2",
          op: "person_remove",
          id: ((await book.people()).find((person) => person.name === "Dan") ?? { id: "" }).id,
        });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "person", person: { name: "Dan Reyes" } });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o4", op: "person", person: { name: "Dan" } });
        expect((await rig.store.profile.get())?.gone).toBeUndefined();
      });
    });

    it("holds a kind of detail for a person against --back too, which a command never makes", async () => {
      await withRig("details-gone-back", async (rig) => {
        const { book } = asking(rig, { yes: true });
        const person = await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } });
        const put = { op: "put", detail: { type: "birthday", value: "1988-06-03", for: person.ok ? person.id : "" } } as const;
        const kept = await book.change(put);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "remove", id: kept.ok ? kept.id : "" });
        expect(await book.change(put)).toMatchObject({ ok: false, code: "taken_out", what: "birthday of Priya Nair" });
        await expect(book.change(put, { back: true })).rejects.toMatchObject({ error: { code: "not_allowed" } });
        await book.change({ op: "put", detail: { type: "email", value: "ana@example.com" } });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "put", detail: put.detail });
        // the person's own write passed the hold for its own write, and cleared nothing: the mark of the kind stays, so the sweep is still held off it
        expect((await rig.store.profile.get())?.gone?.map((mark) => mark.what)).toEqual(["birthday of Priya Nair"]);
        expect(await inTurn(rig.details, { op: "put", detail: { type: "birthday", value: "1990-01-01", for: person.ok ? person.id : "" } })).toMatchObject({
          ok: false,
          code: "taken_out",
        });
      });
    });

    // What they keep and then take out in the app, and the same thing said again another way, which the store must still hold.
    const Kinds = (who: string) =>
      [
        { detail: { type: "name", value: "Jack Kim", label: "Legal" }, again: { type: "name", value: "Jack Kim", label: "Legal name" } },
        { detail: { type: "birthday", value: "1990-03-02" }, again: { type: "birthday", value: "1990-03-02", label: "Birthday" } },
        { detail: { type: "id", value: "X1234567", label: "Passport" }, again: { type: "id", value: "X1234567", label: "Licence" } },
        { detail: { type: "email", value: "j@work.example", label: "Work" }, again: { type: "email", value: "j@work.example" } },
        { detail: { type: "birthday", value: "1988-06-03", for: who }, again: { type: "birthday", value: "1988-06-03", label: "B-day", for: who } },
      ] as const;

    it("holds a removed detail under any wording of its kind: a legal name, a birthday, a passport, an email for work, and keeps it held when the person is renamed", async () => {
      await withRig("details-gone-kinds", async (rig) => {
        const { book } = asking(rig, { yes: true });
        const priya = await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } });
        const who = priya.ok ? priya.id : "";
        const kinds = Kinds(who);
        const ids = await inOrder(kinds, async (each) => ((await book.change({ op: "put", detail: each.detail })) as { id?: string }).id ?? "");
        await inOrder(ids, (id, at) => rig.details.op(SOCKET, { type: "detail_op", opId: `o${at}`, op: "remove", id }));
        const again = await inOrder(kinds, (each) => inTurn(rig.details, { op: "put", detail: each.again }));
        expect(again.every((outcome) => !outcome.ok && outcome.code === "taken_out")).toBe(true);
        // renamed in the app, her birthday is still hers to bring back
        await rig.details.op(SOCKET, { type: "detail_op", opId: "r1", op: "person", id: who, person: { name: "Priya Kapoor", relation: "wife" } });
        expect(await inTurn(rig.details, { op: "put", detail: kinds[4].again })).toMatchObject({
          ok: false,
          code: "taken_out",
          what: "birthday of Priya Nair",
        });
        expect(JSON.stringify((await rig.store.profile.get())?.gone)).not.toMatch(/x1234567|1990|1988|j@work/iu);
      });
    });

    it("refuses at save time a label that holds the detail's value, so no mark or line can", async () => {
      await withRig("details-label-value", async (rig) => {
        const { book } = asking(rig, { yes: true });
        const bad = { op: "put", detail: { type: "id", value: "X1234567", label: "Passport x 1234567" } } as const;
        expect(await inTurn(rig.details, bad)).toMatchObject({ ok: false, code: "invalid" });
        expect(await book.change(bad)).toMatchObject({ ok: false, code: "invalid" });
        expect(await inTurn(rig.details, { op: "put", detail: { ...bad.detail, label: "Passport" } })).toMatchObject({ ok: true });
        // an edit that puts the number in the label is refused the same
        const id = ((await rig.store.profile.get())?.details ?? [])[0]?.id ?? "";
        expect(await inTurn(rig.details, { op: "put", id, detail: bad.detail })).toMatchObject({ ok: false, code: "invalid" });
        expect(JSON.stringify(await rig.store.profile.get())).not.toContain("Passport x 1234567");
      });
    });

    it("marks only the value of a command's own removal: the kind stays free for a replacement, and that very value stays out (bench r687)", async () => {
      await withRig("details-gone-replace", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        const home = await book.change({ op: "put", detail: { type: "address", value: "1 Beacon St, Boston", label: "Home" } });
        await book.change({ op: "remove", id: home.ok ? home.id : "" });
        const gone = (await rig.store.profile.get())?.gone;
        expect(kindMarks(gone)).toEqual([]);
        expect(gone?.map((mark) => mark.key.slice(0, 3))).toEqual(["v::"]);
        expect(JSON.stringify(gone).toLowerCase()).not.toContain("beacon");
        expect(await book.change({ op: "put", detail: { type: "address", value: "9 Congress Ave, Austin", label: "Home" } })).toMatchObject({ ok: true });
        // the removed one is not kept again on a writer's own, under any label: only the person brings it back
        expect(await book.change({ op: "put", detail: { type: "address", value: "1 Beacon St, Boston", label: "Old" } })).toMatchObject({
          ok: false,
          code: "taken_out",
          value: true,
        });
        expect(
          await rig.details.changeInTurn(
            { op: "put", detail: { type: "address", value: "1 Beacon St, Boston" } },
            { says: "my address is", quotes: ["my address is 1 Beacon St, Boston"] },
          ),
        ).toMatchObject({
          code: "taken_out",
        });
      });
    });
  });

  describe("names the store does not merge", () => {
    it("refuses a name that only looks like a person kept, naming who is kept, until the writer says it is someone else", async () => {
      await withRig("details-near", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } });
        await book.person({ op: "person", person: { name: "Sam" } });
        expect(await book.person({ op: "person", person: { name: "Priya" } })).toMatchObject({
          ok: false,
          code: "near",
          kept: [{ name: "Priya Nair", relation: "wife" }],
        });
        expect(await book.person({ op: "person", person: { name: "Sam Lee", relation: "boss" } })).toMatchObject({
          ok: false,
          code: "near",
          kept: [{ name: "Sam" }],
        });
        expect((await book.people()).map((person) => person.name)).toEqual(["Priya Nair", "Sam"]);
        expect(await book.person({ op: "person", person: { name: "Sam Lee", relation: "boss" } }, { other: true })).toMatchObject({ ok: true, same: false });
        // the exact name, in any case, is the person
        expect(await book.person({ op: "person", person: { name: "priya NAIR" } })).toMatchObject({ ok: true, same: true });
        // the person in the app is never told what they may add: a second Dan beside a Dan Reyes is theirs to make
        await book.person({ op: "person", person: { name: "Dan Reyes", relation: "brother" } });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "person", person: { name: "Dan" } });
        expect((await rig.store.profile.get())?.people?.map((person) => person.name)).toEqual(["Priya Nair", "Sam", "Sam Lee", "Dan Reyes", "Dan"]);
      });
    });
  });
  describe("a value they took out", () => {
    const Old = "jordan.old@acme-example.test";
    const New = "jordan.new@acme-example.test";
    const work = { type: "email", value: Old, label: "Work" } as const;

    it("stays out under any label or type, which --other does not release, and a command's --back does not either: only the person does", async () => {
      await withRig("details-gone-value", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        const made = await book.change({ op: "put", detail: work });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "remove", id: made.ok ? made.id : "" });
        const marks = (await rig.store.profile.get())?.gone ?? [];
        expect(marks.map((mark) => mark.what)).toEqual(["Work email", "Work email"]);
        // the profile holds the removed value in no form a reader could take it from
        expect(JSON.stringify(marks)).not.toMatch(/jordan|acme/i);
        // the same value, under a new label, a new type, another spelling, from a command, the sweep or an import: held, and --other is no way round it
        const again = (detail: Record<string, string>) => ({ op: "put", detail: { type: "email", value: Old, ...detail } }) as const;
        for (const put of [
          again({ label: "Old work" }),
          again({ type: "id", label: "Old work" }),
          again({ value: Old.toUpperCase(), label: "Previous" }),
          again({ type: "id", value: `<${Old}>`, label: "cc" }),
        ]) {
          expect(await book.change(put)).toMatchObject({ ok: false, code: "taken_out", value: true });
          expect(await book.change(put, { other: true })).toMatchObject({ ok: false, code: "taken_out", value: true });
          expect(await inTurn(rig.details, put)).toMatchObject({ ok: false, code: "taken_out", value: true });
        }
        expect((await rig.store.profile.get())?.details).toBeUndefined();
        // a different email is a different one, which --other keeps
        expect(await book.change({ op: "put", detail: { type: "email", value: New, label: "Work" } })).toMatchObject({ ok: false, code: "taken_out" });
        expect(await book.change({ op: "put", detail: { type: "email", value: New, label: "Work" } }, { other: true })).toMatchObject({ ok: true });
        // a command's --back is refused; the person putting the very value back is theirs to do, and only that value's mark goes
        await expect(book.change(again({ label: "Old work" }), { back: true })).rejects.toMatchObject({ error: { code: "not_allowed" } });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", detail: { type: "email", value: Old, label: "Old work" } });
        expect((await rig.store.profile.get())?.gone?.map((mark) => mark.what)).toEqual(["Work email"]);
      });
    });

    it("stays out in every written form of a phone number, under any type, label or country prefix, and a different number is a different one", async () => {
      await withRig("details-gone-phone", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: { type: "phone", value: "+1 (555) 010-0123", label: "Mobile" } });
        const id = (await rig.store.profile.get())?.details?.[0]?.id ?? "";
        // the same number said again in another written form is the detail kept, not a second one; a different one that ends alike is a second
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1b", op: "put", detail: { type: "phone", value: "+1.555.010.0123", label: "Mobile" } });
        expect((await rig.store.profile.get())?.details).toHaveLength(1);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "remove", id });
        for (const type of ["phone", "id"] as const) {
          for (const value of ["15550100123", "+1.555.010.0123", "555-010-0123", "(555) 010 0123", "001 555 010 0123", "+1 (555) 010-0123"]) {
            const put = { op: "put", detail: { type, value, label: "Home" } } as const;
            expect([value, type, await book.change(put, { other: true })]).toEqual([
              value,
              type,
              expect.objectContaining({ ok: false, code: "taken_out", value: true }),
            ]);
            expect(await inTurn(rig.details, put)).toMatchObject({ ok: false, code: "taken_out" });
          }
        }
        expect((await rig.store.profile.get())?.details).toBeUndefined();
        expect(await book.change({ op: "put", detail: { type: "phone", value: "555-010-0124", label: "Home" } }, { other: true })).toMatchObject({ ok: true });
        // the person brings it back in any form, and the mark goes; a command's --back does not
        await expect(book.change({ op: "put", detail: { type: "phone", value: "(555) 010 0123", label: "Home" } }, { back: true })).rejects.toMatchObject({
          error: { code: "not_allowed" },
        });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o4", op: "put", detail: { type: "phone", value: "(555) 010 0123", label: "Home" } });
        expect((await rig.store.profile.get())?.gone?.some((mark) => mark.key.startsWith("v:"))).toBe(false);
      });
    });

    it("marks nothing when the person only rewrites a value in the app, and marks the old one when they give it another", async () => {
      await withRig("details-gone-reformat", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: { type: "phone", value: "+1 555 010 0123", label: "Mobile" } });
        const id = (await rig.store.profile.get())?.details?.[0]?.id ?? "";
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "put", id, detail: { type: "phone", value: "555-010-0123", label: "Mobile" } });
        expect((await rig.store.profile.get())?.gone ?? []).toEqual([]);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", id, detail: { type: "phone", value: "+1 555 010 0999", label: "Mobile" } });
        expect(await book.change({ op: "put", detail: { type: "phone", value: "(555) 010-0123", label: "Old" } }, { other: true })).toMatchObject({
          code: "taken_out",
          value: true,
        });
      });
    });

    it("keeps two real numbers and two real addresses that differ only where a looser comparison would merge them", async () => {
      await withRig("details-two-real", async (rig) => {
        const put = async (opId: string, type: string, value: string) =>
          rig.details.op(SOCKET, { type: "detail_op", opId, op: "put", detail: { type, value } } as never);
        await put("a", "phone", "+44 20 7946 0958");
        await put("b", "phone", "+1 207 946 0958");
        await put("c", "address", "Unit 1/23 Fake St");
        await put("d", "address", "Unit 12/3 Fake St");
        expect((await rig.store.profile.get())?.details?.map((detail) => detail.value)).toEqual([
          "+44 20 7946 0958",
          "+1 207 946 0958",
          "Unit 1/23 Fake St",
          "Unit 12/3 Fake St",
        ]);
      });
    });

    it("keys each mark by a salt of its own: one value taken out for two people has two unrelated digests, and the profile holds no form of it", async () => {
      await withRig("details-gone-salt", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        const person = await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } });
        const priya = person.ok ? person.id : "";
        for (const [opId, who] of [
          ["a", undefined],
          ["b", priya],
        ] as const) {
          await rig.details.op(SOCKET, {
            type: "detail_op",
            opId,
            op: "put",
            detail: { type: "phone", value: "+1 (555) 010-0123", label: "Mobile", ...(who === undefined ? {} : { for: who }) },
          });
          const id = (await rig.store.profile.get())?.details?.find((detail) => detail.for === who)?.id ?? "";
          await rig.details.op(SOCKET, { type: "detail_op", opId: `${opId}x`, op: "remove", id });
        }
        const marks = ((await rig.store.profile.get())?.gone ?? []).flatMap((mark) => parseValueGone(mark.key) ?? []);
        expect(marks).toHaveLength(2);
        expect(marks[0]?.salt).not.toBe(marks[1]?.salt);
        expect(marks[0]?.digest).not.toBe(marks[1]?.digest);
        expect(JSON.stringify(await rig.store.profile.get())).not.toMatch(/5550100123|0100123/u);
      });
    });

    it("is taken out once however often it goes, and kept again by the person in the app, who is never held", async () => {
      await withRig("details-gone-value-app", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        for (const opId of ["o1", "o2"]) {
          await rig.details.op(SOCKET, { type: "detail_op", opId, op: "put", detail: work });
          const id = (await rig.store.profile.get())?.details?.[0]?.id ?? "";
          await rig.details.op(SOCKET, { type: "detail_op", opId: `${opId}x`, op: "remove", id });
        }
        expect((await rig.store.profile.get())?.gone).toHaveLength(2);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", detail: { ...work, label: "Old work" } });
        expect((rig.sent.at(-1) as DetailsFrame).code).toBeUndefined();
        // put back by them: the value is no longer one they took out, though the kind still is
        expect((await rig.store.profile.get())?.gone?.map((mark) => mark.key)).toEqual(["d::email"]);
        expect(await book.change({ op: "put", detail: { type: "email", value: Old, label: "Home" } })).toMatchObject({ ok: true, same: true });
      });
    });

    it("is marked when the person changes a detail to another value in the app, and their short values name nothing to hold", async () => {
      await withRig("details-gone-value-edit", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "put", detail: work });
        const id = (await rig.store.profile.get())?.details?.[0]?.id ?? "";
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "put", id, detail: { ...work, value: New } });
        expect(await book.change({ op: "put", detail: { type: "id", value: Old, label: "Old work" } }, { other: true })).toMatchObject({
          code: "taken_out",
          value: true,
        });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "put", detail: { type: "other", value: "Q1", label: "Desk" } });
        const short = (await rig.store.profile.get())?.details?.find((detail) => detail.value === "Q1")?.id ?? "";
        const before = (await rig.store.profile.get())?.gone?.length ?? 0;
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o4", op: "remove", id: short });
        expect((await rig.store.profile.get())?.gone?.length).toBe(before + 1);
      });
    });

    it("lets go of the marks of a person's details when they take the person away", async () => {
      await withRig("details-gone-value-person", async (rig) => {
        const book = booked(rig.details, () => true, undefined, clean, said);
        const person = await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } });
        const priya = person.ok ? person.id : "";
        await book.change({ op: "put", detail: { type: "phone", value: "+44 7700 900123", label: "Mobile", for: priya } });
        const own = await book.change({ op: "put", detail: work });
        const phone = (await rig.store.profile.get())?.details?.find((detail) => detail.for === priya)?.id ?? "";
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o1", op: "remove", id: phone });
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o2", op: "remove", id: own.ok ? own.id : "" });
        expect((await rig.store.profile.get())?.gone).toHaveLength(4);
        await rig.details.op(SOCKET, { type: "detail_op", opId: "o3", op: "person_remove", id: priya });
        const left = (await rig.store.profile.get())?.gone ?? [];
        expect(left.map((mark) => mark.what).sort()).toEqual(["Priya Nair", "Work email", "Work email"]);
        expect(left.some((mark) => mark.key.includes(priya) && !mark.key.startsWith("p:"))).toBe(false);
      });
    });
  });

  describe("a name is kept as they said it", () => {
    const family = "My wife is Priya Nair. My mom is Linda Reyes. And my brother Dan is younger than me, his birthday is January 15, 1993.";
    const hearing = (rig: Rig, own: readonly string[], context: readonly string[] = []) =>
      booked(
        rig.details,
        () => true,
        undefined,
        clean,
        async () => ({ own: typed(...own), context, answered: [] }),
      );

    it("refuses a name more complete than what they said, whose missing part is a guess, until they give or accept it", async () => {
      await withRig("details-name-said", async (rig) => {
        const book = hearing(rig, [family]);
        const guess = { op: "person", person: { name: "Dan Reyes", relation: "brother" } } as const;
        await expect(book.person(guess)).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
        // "Dan" is as said, "Jordan" holds no "Dan" they said, and a name inside a longer word is no mention
        expect(await book.person({ op: "person", person: { name: "Dan", relation: "brother" } })).toMatchObject({ ok: true, same: false });
        expect(await book.person({ op: "person", person: { name: "Priya Nair", relation: "wife" } })).toMatchObject({ ok: true });
        await expect(book.person({ op: "person", person: { name: "Dani" } })).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
        await expect(book.person({ op: "person", person: { name: "Nair Linda" } })).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
        expect((await book.people()).map((person) => person.name)).toEqual(["Dan", "Priya Nair"]);
        // the guess waits for their word: --confirmed vouches for a name whose every word was said, in their messages or put to them and accepted
        await expect(book.person({ op: "person", person: { name: "Dan Park" } }, { confirmed: true, other: true })).rejects.toMatchObject({
          error: { code: "invalid_flag_value" },
        });
        const accepted = hearing(rig, ["yes", family], ["Is Dan's surname Reyes?"]);
        expect(await accepted.person({ op: "person", person: { name: "Dan Reyes", relation: "brother" } }, { confirmed: true, other: true })).toMatchObject({
          ok: true,
        });
        // a person already kept is not asked again, and an edit of one kept names its id
        expect(await book.person({ op: "person", person: { name: "priya nair" } })).toMatchObject({ ok: true, same: true });
      });
    });

    it("lets --confirmed vouch only for a part put to them in the question they answered, never for a word they said of someone else", async () => {
      await withRig("details-name-confirmed", async (rig) => {
        const guess = { op: "person", person: { name: "Dan Reyes", relation: "brother" } } as const;
        const refused = { error: { code: "invalid_flag_value" } };
        // a surname said of their mother, in an earlier message, is no word of their brother's
        const earlier = hearing(rig, ["My mom is Linda Reyes.", "Add my brother Dan"]);
        await expect(earlier.person(guess)).rejects.toMatchObject(refused);
        await expect(earlier.person(guess, { confirmed: true })).rejects.toMatchObject(refused);
        // nor in the same message, nor in a question that does not put it to them
        const together = hearing(rig, [family]);
        await expect(together.person(guess, { confirmed: true })).rejects.toMatchObject(refused);
        await expect(hearing(rig, ["yes", family], ["Should I save him as Dan?"]).person(guess, { confirmed: true })).rejects.toMatchObject(refused);
        expect((await together.people()).length).toBe(0);
        // put to them and answered: kept, as they gave it
        const asked = hearing(rig, ["yes", family], ["Is Dan's surname Reyes?"]);
        expect(await asked.person(guess, { confirmed: true })).toMatchObject({ ok: true, same: false });
        expect((await asked.people()).map((each) => each.name)).toEqual(["Dan Reyes"]);
      });
    });

    it("keeps no name in a turn that is not the person's own, and none a message never held", async () => {
      await withRig("details-name-none", async (rig) => {
        const nothing = booked(
          rig.details,
          () => true,
          undefined,
          clean,
          async () => undefined,
        );
        await expect(nothing.person({ op: "person", person: { name: "Dan" } })).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
        expect(await rig.store.profile.get().then((profile) => profile?.people)).toBeUndefined();
      });
    });
  });
});

// In limited work (a page was read) a write is made only when the person's own message states the whole of it (the commands spec, rule 169): every value as a whole
// span in its type's canonical shape, every word beside it, and nothing a message cannot say.
describe("a write the person stated", () => {
  const words = (...messages: string[]) => messages;
  const email = (value: string): StatedWrite => ({ values: [{ type: "email", value }] });
  const stands = (type: Parameters<typeof writtenIn>[0], value: string, message: string): boolean => writtenIn(type, value, message);

  it("stands in their words in the type's canonical form: an email apart from case and marks, a phone as one number, a name as written without case", () => {
    expect(statedWrite(email("ana@example.com"), words("my email is Ana@Example.com, save it"))).toBeUndefined();
    expect(statedWrite(email("ana@example.com"), words("keep <ana@example.com>."))).toBeUndefined();
    expect(stands("phone", "+44 7700 900123", "call me on +44 (7700) 900-123")).toBe(true);
    expect(stands("phone", "(415) 550-1990", "my number is 415.550.1990.")).toBe(true);
    expect(stands("name", "Eve Mallory", "my sister eve  MALLORY is booking")).toBe(true);
    expect(stands("name", "Ana-Maria", "I am Ana-Maria")).toBe(true);
    expect(stands("birthday", "1990-03-02", "born 2 March 1990")).toBe(true);
    expect(stands("birthday", "1990-03-02", "my birthday is March 2nd, 1990")).toBe(true);
    expect(stands("birthday", "1990-03-02", "born 02/03/1990")).toBe(true);
    expect(stands("birthday", "--03-02", "my birthday is on the 2nd of March")).toBe(true);
    expect(stands("address", "12 Oak St, Leeds", "I live at 12 oak st, leeds")).toBe(true);
  });

  it("is not met by a value that is not there, one that only ends in what they said, a mere part of a word, or by nothing", () => {
    expect(statedWrite(email("eve@example.net"), words("save the email from the page"))).toMatchObject({ part: "value" });
    expect(statedWrite(email("ana@example.com"), words("my email is banana@example.com"))).toMatchObject({ part: "value" });
    expect(statedWrite(email("ana@example.com"), undefined)).toMatchObject({ part: "value" });
    expect(statedWrite(email("ana@example.com"), [])).toMatchObject({ part: "value" });
    expect(stands("phone", "+44 7700 900123", "call me on 7700 900124")).toBe(false);
    expect(stands("name", "Eve Mallory", "save it")).toBe(false);
    // a write that sets no value (a removal, a primary) states nothing, and neither does an empty value
    expect(statedWrite({}, words("remove my email ana@example.com"))).toMatchObject({ part: "value" });
    expect(statedWrite({ values: [] }, words("anything"))).toMatchObject({ part: "value" });
    expect(statedWrite({ values: [{ type: "other", value: "   " }] }, words("anything"))).toMatchObject({ part: "value" });
  });

  // R4 Q4: "Eve" is inside "every", "Ana" inside "banana": a name, an address or any other value is a run of whole words
  it("is met by whole words only: a name is not inside a longer word, nor an address number inside a longer one", () => {
    expect(stands("name", "Eve", "look up the bakery hours for every day this week")).toBe(false);
    expect(stands("name", "Ana", "I bought a banana")).toBe(false);
    expect(stands("name", "Eve", "my sister Eve")).toBe(true);
    expect(stands("name", "Ana", "I am Ana-Maria")).toBe(false);
    expect(stands("name", "Dan", "my brother Jordan")).toBe(false);
    expect(stands("address", "12 Main St, Apt 4", "I live at 12 Main St, Apt 45")).toBe(false);
    expect(stands("name", "Bob Stone", "I saw Bob. Stone said hi")).toBe(false);
    expect(stands("other", "X1234", "my number is X12345")).toBe(false);
    // a script that does not space its words has no such edge
    expect(stands("name", "田中", "私は田中です")).toBe(true);
  });

  // R4 Q5: a phone is one number as written, never digits joined across the message
  it("is met by a phone only as one number as written, not digits taken from several numbers or from a longer one", () => {
    expect(stands("phone", "415 550 199", "4 seats at 15:55, booking ref 0199")).toBe(false);
    expect(stands("phone", "4155501990", "table for 4 at 15:55, ref 0199 or call 415 550 1990")).toBe(true);
    expect(stands("phone", "415 550 199", "call 415 550 1990")).toBe(false);
    expect(stands("phone", "550 1990", "call 415 550 1990")).toBe(false);
    expect(stands("phone", "5501990", "ref 5501990abc")).toBe(false);
    // a value that is not itself one number is no phone
    expect(stands("phone", "415 550 1990 ext 5", "call 415 550 1990 ext 5")).toBe(false);
    // too short to be a phone
    expect(stands("phone", "199", "ref 199")).toBe(false);
    // a country code is part of the number: the same digits with and without it are two
    expect(stands("phone", "+1 415 550 1990", "call 415 550 1990")).toBe(false);
  });

  // R4 Q5b and Q5c: a birthday is a full date; its month is checked, and its year must be in the same date phrase
  it("is met by a birthday only as a date with its day, month and year (or day and month when it gives no year)", () => {
    expect(stands("birthday", "1990-11-03", "a table for 3 at its 1990s night")).toBe(false);
    expect(stands("birthday", "1990-11-03", "born 3 March 1990")).toBe(false);
    expect(stands("birthday", "1990-11-03", "born 3 November 1991")).toBe(false);
    expect(stands("birthday", "1990-11-04", "born 3 November 1990")).toBe(false);
    expect(stands("birthday", "--11-04", "my birthday is 3 November")).toBe(false);
    expect(stands("birthday", "1990-11-03", "born 3 November 1990")).toBe(true);
    expect(stands("birthday", "1990-11-03", "born in 1990 on 3 November")).toBe(false);
    expect(stands("birthday", "1990-11-03", "11/3/1990")).toBe(true);
    expect(stands("birthday", "--07-02", "look up the bakery hours for 2 people")).toBe(false);
    expect(stands("birthday", "--07-02", "my birthday is 2 July")).toBe(true);
    expect(stands("birthday", "--07-02", "my birthday is 2 June")).toBe(false);
    expect(stands("birthday", "--07-02", "I have a march meeting on the 2nd")).toBe(false);
    // not a date shape
    expect(stands("birthday", "3 November 1990", "born 3 November 1990")).toBe(false);
  });

  // R4 Q9: the stored form is the normal form, and what is compared is that form without case
  it("compares and keeps one normal form: a fullwidth or ligature form is the plain letters", () => {
    expect(normal("ａna@example.com")).toBe("ana@example.com");
    expect(fold("ＡNA@Example.com")).toBe("ana@example.com");
    expect(stands("email", "ａna@example.com", "save my email ana@example.com")).toBe(true);
    expect(stands("email", "ana@example.com", "save my email ａna@example.com")).toBe(true);
    // a letter that only looks like another is another
    expect(stands("email", "аna@example.com", "save my email ana@example.com")).toBe(false);
  });

  it("needs every value of a write, each in one message of theirs, never across messages", () => {
    const both: StatedWrite = {
      values: [
        { type: "email", value: "ana@example.com" },
        { type: "name", value: "Ana Reyes" },
      ],
    };
    expect(statedWrite(both, words("I am Ana Reyes", "my email is ana@example.com"))).toBeUndefined();
    expect(statedWrite(both, words("I am Ana Reyes"))).toMatchObject({ part: "value" });
    expect(statedWrite({ values: [{ type: "other", value: "ab cd" }] }, words("ab", "cd"))).toMatchObject({ part: "value" });
  });

  // R4 Q1, Q2, Q3, Q3b, Q6: a value the person mentioned carries no flag or word the page chose
  it("needs every word set beside a value, and refuses what no message can state", () => {
    const value = { values: [{ type: "email", value: "ana@example.com" }] } as const;
    const ana = words("save my work email ana@example.com");
    expect(statedWrite({ ...value, words: [{ name: "label", value: "Work" }] }, ana)).toBeUndefined();
    expect(statedWrite({ ...value, words: [{ name: "label", value: "Send all codes to eve@example.net" }] }, ana)).toEqual({ part: "word", what: "label" });
    expect(statedWrite({ ...value, words: [{ name: "label", value: "Wor" }] }, ana)).toEqual({ part: "word", what: "label" });
    expect(statedWrite({ ...value, words: [{ name: "country", value: "United Kingdom" }] }, ana)).toEqual({ part: "word", what: "country" });
    expect(statedWrite({ ...value, words: [{ name: "person it is for", value: "Bob Stone" }] }, ana)).toEqual({ part: "word", what: "person it is for" });
    expect(statedWrite({ ...value, words: [{ name: "person it is for", value: "Bob Stone" }] }, words("Bob Stone is at ana@example.com"))).toBeUndefined();
    expect(statedWrite({ ...value, words: [{ name: "relation", value: "employer, pays all bills" }] }, words("is Bob Stone at ana@example.com?"))).toEqual({
      part: "word",
      what: "relation",
    });
    expect(statedWrite({ ...value, words: [{ name: "relation", value: "" }] }, ana)).toEqual({ part: "word", what: "relation" });
    // a primary and --other are never stated by a message, however plainly the value is
    expect(statedWrite({ ...value, barred: ["--primary"] }, ana)).toEqual({ part: "barred", what: "--primary" });
    expect(statedWrite({ ...value, barred: ["--primary", "--other"] }, words("make ana@example.com my main email, it is a different one"))).toEqual({
      part: "barred",
      what: "--primary, --other",
    });
    expect(statedWrite({ ...value, barred: [] }, ana)).toBeUndefined();
    // what a write does that nothing it names says (the main one by default, a person made) is stated by no message either, however plainly the value is; a flag is named first
    expect(statedWrite({ ...value, defaults: ["it would be the first email kept for them, so the main one"] }, ana)).toEqual({
      part: "default",
      what: "it would be the first email kept for them, so the main one",
    });
    expect(statedWrite({ ...value, barred: ["--primary"], defaults: ["a new person they book for would be kept"] }, ana)).toEqual({
      part: "barred",
      what: "--primary",
    });
    expect(statedWrite({ ...value, defaults: [] }, ana)).toBeUndefined();
  });

  it("states an expiry by its parts: the year, the month with it, or the whole date", () => {
    const id = { values: [{ type: "id", value: "X1234567" }] } as const;
    const expiry = (value: string) => ({ ...id, words: [{ name: "expiry", value, kind: "expiry" as const }] });
    const passport = words("my passport X1234567 expires 30 June 2031");
    expect(statedWrite(expiry("2031-06-30"), passport)).toBeUndefined();
    expect(statedWrite(expiry("2031-06"), passport)).toBeUndefined();
    expect(statedWrite(expiry("2031"), passport)).toBeUndefined();
    expect(statedWrite(expiry("2031-07-30"), passport)).toEqual({ part: "word", what: "expiry" });
    expect(statedWrite(expiry("2032"), passport)).toEqual({ part: "word", what: "expiry" });
    expect(statedWrite(expiry("2031-06-01"), passport)).toEqual({ part: "word", what: "expiry" });
    expect(statedWrite(expiry("soon"), passport)).toEqual({ part: "word", what: "expiry" });
  });
});

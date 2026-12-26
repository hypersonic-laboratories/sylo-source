// A line started over by an account that has a talk card (./line-over.ts; crypto objects spec, rule 357): the next card is made with it, whatever step the
// app stops at, against the real crypto core on both sides (./test-talk.ts). What must never be left behind a start is a new line beside the card the
// chats have already: their logs would refuse it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { memoryStore } from "../platform/device-store.ts";
import { type LineOver, noteBeforeFirst, startLineOver } from "./line-over.ts";
import { forgetSignedFirstForTests, type PublishInput, publishRecord } from "./own-line.ts";
import { lookAndNote, owedToChats } from "./talk-owed.ts";
import { type Ending, Life, newPhone, opensServed, type Phone, publishInput, secondPhone, start, talkInput } from "./test-talk.ts";

afterEach(() => {
  forgetSignedFirstForTests();
});

const me = (phone: Phone): string => encodeBase64url(phone.device.account());
const writes = (phone: Phone): string[] => phone.backend.log.filter((what) => !what.startsWith("GET "));

/** The store of a phone within its life, so a note's write is a step of its own. */
function lived(phone: Phone): Phone["store"] {
  const { store, life } = phone;
  return { get: (key) => store.get(key), set: (key, value) => life.does(() => store.set(key, value)), delete: (key) => life.does(() => store.delete(key)) };
}

function lineOf(phone: Phone): Omit<PublishInput, "beforeFirst"> {
  return { ...publishInput(phone), store: lived(phone) };
}

function over(phone: Phone): Promise<LineOver> {
  return startLineOver({ line: lineOf(phone), talk: talkInput(phone) });
}

/** What a phone's start does of itself: the line and its card, then the talk keys. */
async function atStart(phone: Phone): Promise<void> {
  const device = phone.device.talkDevice();
  await publishRecord({ ...lineOf(phone), ...(device === undefined ? {} : { beforeFirst: noteBeforeFirst(phone.store, device) }) });
  await lookAndNote(phone.store, talkInput(phone));
}

/** A phone whose account has its line and its first talk card; with `lost`, one whose line the backend lost since. */
async function withCard(lost: boolean): Promise<Phone> {
  const phone = await newPhone();
  await atStart(phone);
  if (lost) {
    phone.backend.line = [];
    phone.backend.card = undefined;
  }
  phone.backend.log.splice(0);
  phone.keys.prompts.splice(0);
  return phone;
}

describe.skipIf(noPhoneCore)("starting a line over", () => {
  test("the next talk card goes out before the new statement, with one check of the person, and is owed to the chats", async () => {
    const phone = await withCard(false);
    const old = phone.backend.line[0];
    expect(await over(phone)).toEqual({ state: "started" });
    expect(writes(phone)).toEqual(["POST /v1/changesets", "PUT /v1/people/talk-card", "PUT /v1/people/line", "PUT /v1/people/card"]);
    expect(phone.backend.line).toHaveLength(1);
    expect(phone.backend.line[0]).not.toEqual(old);
    expect(phone.backend.served).toMatchObject({ rotations: 0, n: 2 });
    expect(opensServed(phone)).toBe(true);
    expect(await owedToChats(phone.store, me(phone))).toEqual({ rotations: 0, n: 2 });
    expect(phone.keys.prompts.length).toBeLessThanOrEqual(1);
  });

  test("where the backend holds no line, the card goes right after the statement", async () => {
    const phone = await withCard(true);
    expect(await over(phone)).toEqual({ state: "started" });
    expect(writes(phone)).toEqual(["PUT /v1/people/line", "PUT /v1/people/card", "POST /v1/changesets", "PUT /v1/people/talk-card"]);
    expect(phone.backend.served).toMatchObject({ rotations: 0, n: 2 });
    expect(opensServed(phone)).toBe(true);
  });

  test("an account with no talk card starts over with none made before it", async () => {
    const phone = await newPhone();
    const old = phone.backend.line[0];
    expect(await startLineOver({ line: lineOf(phone), talk: undefined })).toEqual({ state: "started" });
    expect(phone.backend.line[0]).not.toEqual(old);
    expect(phone.backend.talk).toEqual([]);
  });

  test("a build with no part in talk keys leaves an account that has a card as it is", async () => {
    const phone = await withCard(false);
    expect(await startLineOver({ line: lineOf(phone), talk: undefined })).toEqual({ state: "update" });
    expect(writes(phone)).toEqual([]);
  });

  test("a card that can't be made keeps the old line, and says why", async () => {
    const phone = await withCard(false);
    const old = phone.backend.line[0];
    phone.backend.answer = (what) =>
      what === "PUT /v1/people/talk-card" ? Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "7200" } }) : undefined;
    expect(await over(phone)).toEqual({ state: "waiting", why: "rate_limited", again: 7_200_000 });
    expect(phone.backend.line[0]).toEqual(old);
  });

  /** A run that ends at `last`, the next start, and the person asking once more. */
  async function stopped(lost: boolean, last: number, ending: Ending): Promise<void> {
    const where = `${ending} step ${last}`;
    forgetSignedFirstForTests();
    const phone = await withCard(lost);
    const { backend } = phone;
    const old = backend.line[0];
    await over(await start(phone, new Life(last, ending))).catch(() => undefined);
    forgetSignedFirstForTests();
    const again = await start(phone);
    await atStart(again);
    const isNew = backend.line[0] !== undefined && backend.line[0] !== old;
    expect(!isNew || backend.served?.n === 2, where).toBe(true);
    expect(opensServed(again), where).toBe(true);
    const before = backend.served?.n ?? 0;
    expect(await over(again), where).toEqual({ state: "started" });
    expect(backend.served?.n, where).toBe(before + 1);
    expect(await owedToChats(phone.store, me(phone)), where).toEqual({ rotations: 0, n: before + 1 });
  }

  test.each([
    ["the backend holds the old line", false],
    ["the backend lost it", true],
  ])(
    "stopped at any step where %s, the next start leaves no new line beside the card from before it",
    async (_, lost) => {
      const whole = await start(await withCard(lost));
      await over(whole);
      expect(whole.life.steps).toBeGreaterThan(8);
      for (let last = 1; last <= whole.life.steps; last += 1) {
        await stopped(lost, last, "before");
        await stopped(lost, last, "after");
      }
    },
    120_000,
  );
});

describe.skipIf(noPhoneCore)("a first statement a phone publishes by itself", () => {
  test("on an account whose line the backend lost, the next card follows, though this phone never saw the one before", async () => {
    const phone = await withCard(true);
    const other = await secondPhone(phone);
    await atStart(other);
    expect(phone.backend.line).toHaveLength(1);
    expect(phone.backend.served).toMatchObject({ rotations: 0, n: 2 });
  });

  test("a store that can't take the note keeps the statement from going out", async () => {
    const phone = await withCard(true);
    const other = await secondPhone(phone);
    const device = other.device.talkDevice();
    const full = { ...memoryStore(), set: () => Promise.reject(new Error("full")) };
    const looked =
      device === undefined ? undefined : await publishRecord({ ...publishInput(other), store: other.store, beforeFirst: noteBeforeFirst(full, device) });
    expect(looked).toEqual({ state: "waiting", why: "unavailable" });
    expect(phone.backend.line).toEqual([]);
    expect((await phoneCore()).coreVersion).toBeGreaterThanOrEqual(5);
  });
});

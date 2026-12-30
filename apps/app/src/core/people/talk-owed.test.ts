// What a phone notes of its account's own talk card (./talk-owed.ts): that its chats may not have the newest one yet, over a restart, and the number a
// line that starts over asks the next one to pass.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { noPhoneCore } from "../device/test-core.ts";
import { memoryStore } from "../platform/device-store.ts";
import { lookAndNote, lookAtOwedAndNote, newestNoted, noteCard, noteInChats, notePast, owedToChats } from "./talk-owed.ts";
import { Life, newPhone, type Phone, start, talkInput } from "./test-talk.ts";

const ME = "account";
const at = (rotations: number, n: number) => ({ rotations, n });
const meOf = (phone: Phone): string => encodeBase64url(phone.device.account());

describe("a card the account's chats may not have", () => {
  test("is owed from when it is checked until every chat has it, and again at the next one", async () => {
    const store = memoryStore();
    expect(await owedToChats(store, ME)).toBeUndefined();
    await noteCard(store, ME, at(0, 1));
    expect(await owedToChats(store, ME)).toEqual(at(0, 1));
    await noteInChats(store, ME, at(0, 1));
    expect(await owedToChats(store, ME)).toBeUndefined();
    await noteCard(store, ME, at(1, 1));
    expect(await owedToChats(store, ME)).toEqual(at(1, 1));
  });

  test("the numbers never go back, so an older card or a late answer changes nothing", async () => {
    const store = memoryStore();
    await noteCard(store, ME, at(1, 2));
    await noteInChats(store, ME, at(1, 2));
    await noteCard(store, ME, at(0, 9));
    await noteInChats(store, ME, at(1, 1));
    expect(await newestNoted(store, ME)).toEqual(at(1, 2));
    expect(await owedToChats(store, ME)).toBeUndefined();
  });

  test("a card put in the chats while a newer one was made leaves the newer one owed", async () => {
    const store = memoryStore();
    await noteCard(store, ME, at(0, 1));
    await Promise.all([noteCard(store, ME, at(0, 2)), noteInChats(store, ME, at(0, 1))]);
    expect(await owedToChats(store, ME)).toEqual(at(0, 2));
  });

  test("a note that doesn't read counts as one whose chats have nothing, and one account's says nothing of another's", async () => {
    const store = memoryStore();
    await noteInChats(store, ME, at(0, 1));
    await store.set(`sylo.people.talk-owed.${ME}`, "{");
    await noteCard(store, ME, at(0, 1));
    expect(await owedToChats(store, ME)).toEqual(at(0, 1));
    expect(await owedToChats(store, "another")).toBeUndefined();
  });

  test("a store that can't be read is written nothing over", async () => {
    const store = memoryStore();
    await noteInChats(store, ME, at(0, 1));
    const locked = { ...store, get: () => Promise.reject(new Error("locked")), set: store.set.bind(store) };
    await expect(noteCard(locked, ME, at(0, 2))).rejects.toThrow("locked");
    await noteCard(store, ME, at(0, 1));
    expect(await owedToChats(store, ME)).toBeUndefined();
  });
});

describe.skipIf(noPhoneCore)("the look that notes", () => {
  test("a stop at any step leaves the card owed after the next start, and never one that isn't out", async () => {
    const whole = await start(await newPhone());
    await lookAndNote(whole.store, talkInput(whole));
    const { steps } = whole.life;
    for (let last = 1; last <= steps + 1; last += 1) {
      const phone = await newPhone();
      const stopped = await start(phone, new Life(last));
      const { store } = stopped;
      const lived = { ...store, set: (key: string, value: string) => stopped.life.does(() => store.set(key, value)) };
      await lookAndNote(lived, talkInput(stopped)).catch(() => undefined);
      const owed = await owedToChats(phone.store, meOf(phone));
      expect(owed === undefined || phone.backend.served !== undefined, `step ${last}`).toBe(true);
      const again = await start(phone);
      expect(await lookAndNote(again.store, talkInput(again))).toMatchObject({ state: "ready" });
      expect(await owedToChats(phone.store, meOf(phone)), `step ${last}`).toEqual(at(0, 1));
    }
  }, 60_000);

  test("past the number left by a line that starts over, the next card is made once, and the note is met", async () => {
    const phone = await newPhone();
    await lookAndNote(phone.store, talkInput(phone));
    await notePast(phone.store, meOf(phone), at(0, 1));
    expect(await lookAndNote(phone.store, talkInput(phone))).toMatchObject({ state: "ready", number: at(0, 2) });
    expect(await lookAndNote(phone.store, talkInput(phone))).toMatchObject({ state: "ready", number: at(0, 2) });
    expect(phone.backend.talk).toHaveLength(2);
  });

  test("on the home computer, a card from before a line that started over is never noted owed, and the next is once a phone made it", async () => {
    const phone = await newPhone();
    await lookAndNote(phone.store, talkInput(phone));
    // the home computer's own store, which noted no card yet: told the card that stands, it notes it owed
    const told = memoryStore();
    expect(await lookAtOwedAndNote(told, talkInput(phone))).toMatchObject({ state: "ready", number: at(0, 1) });
    expect(await owedToChats(told, meOf(phone))).toEqual(at(0, 1));
    // one where its line started over first: the card from before is one no chat takes with the new line, and the next is a phone's to make
    const home = memoryStore();
    await notePast(home, meOf(phone), at(0, 1));
    expect(await lookAtOwedAndNote(home, talkInput(phone))).toBeUndefined();
    expect([await newestNoted(home, meOf(phone)), await owedToChats(home, meOf(phone))]).toEqual([undefined, undefined]);
    expect(phone.backend.talk).toHaveLength(1);
    // a phone makes it, and the home computer notes that one, which meets the note
    await notePast(phone.store, meOf(phone), at(0, 1));
    expect(await lookAndNote(phone.store, talkInput(phone))).toMatchObject({ state: "ready", number: at(0, 2) });
    expect(await lookAtOwedAndNote(home, talkInput(phone))).toMatchObject({ state: "ready", number: at(0, 2) });
    expect(await owedToChats(home, meOf(phone))).toEqual(at(0, 2));
    expect(JSON.parse((await home.get(`sylo.people.talk-owed.${meOf(phone)}`)) ?? "{}")).not.toHaveProperty("past");
  });
});

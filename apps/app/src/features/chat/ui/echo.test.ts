// Which choice of a block was sent before, read from the thread (./echo): the picked row stays picked after a reload, the rest passed over, and a
// second pick is never offered.
import { describe, expect, test } from "vitest";

import type { ChatItem } from "../store";
import { echoedKey, messageOf } from "./echo";
import { choiceState } from "./tap";
import type { Choice } from "./UiChoices";

const block = (...lines: string[]) => ["Two stays.", "", "```sylo-ui", "root = Stack([s])", ...lines, "```"].join("\n");
const stays = block('s = Stays([Stay("Montcalm East", "Shoreditch", "£419 total, 2 nights"), Stay("The Hoxton", "Shoreditch", "£412 total, 2 nights")])');
const assistant = (id: string, text: string, serverId?: string) => ({ kind: "assistant", id, text, ...(serverId ? { serverId } : {}) }) as unknown as ChatItem;
const user = (id: string, text: string) => ({ kind: "user", id, text, at: 0 }) as unknown as ChatItem;
const CHOICES = [
  { key: "0:0", send: "The hotel room at Montcalm East, £419 total, 2 nights" },
  { key: "0:1", send: "The hotel room at The Hoxton, £412 total, 2 nights" },
];

describe("a pick that is in the thread is the block's pick", () => {
  test("the message of the person's with exactly the words a row sends", () => {
    const items = [user("u1", "a hotel in Shoreditch"), assistant("m1", stays, "srv-1"), user("u2", "The hotel room at The Hoxton, £412 total, 2 nights")];
    expect(echoedKey(items, "srv-1:0", CHOICES)).toBe("0:1");
    expect(echoedKey(items, "m1:0", CHOICES)).toBe("0:1");
  });

  test("a block nobody picked from is open, and so is one whose pick was typed in other words", () => {
    expect(echoedKey([assistant("m1", stays)], "m1:0", CHOICES)).toBeUndefined();
    expect(echoedKey([assistant("m1", stays), user("u", "the Hoxton please")], "m1:0", CHOICES)).toBeUndefined();
  });

  test("a message before the block is not its pick", () => {
    const items = [user("u", CHOICES[0]?.send ?? ""), assistant("m1", stays)];
    expect(echoedKey(items, "m1:0", CHOICES)).toBeUndefined();
  });

  test("the look stops at the next reply with a block of its own: its picks are its own", () => {
    const items = [assistant("m1", stays), assistant("m2", stays), user("u", CHOICES[0]?.send ?? "")];
    expect(echoedKey(items, "m1:0", CHOICES)).toBeUndefined();
    expect(echoedKey(items, "m2:0", CHOICES)).toBe("0:0");
  });

  test("a reply with no block between them does not stop it", () => {
    const items = [assistant("m1", stays), assistant("m2", "Good pick."), user("u", CHOICES[0]?.send ?? "")];
    expect(echoedKey(items, "m1:0", CHOICES)).toBe("0:0");
  });

  test("choices that send nothing are never matched", () => {
    expect(echoedKey([assistant("m1", stays), user("u", "x")], "m1:0", [{ key: "0:0", send: undefined }])).toBeUndefined();
  });

  test("a block's key names its message", () => {
    expect(messageOf("srv-1:2")).toBe("srv-1");
    expect(messageOf("lab:cut:60")).toBe("lab:cut");
  });
});

describe("what that makes of the rows", () => {
  const choice = (key: string, text: string): Choice => ({ key, title: text, tap: { kind: "send", text }, hint: undefined }) as Choice;

  test("the one sent is chosen and the others passed over, so there is no second pick", () => {
    const [a, b] = [choice("0:0", "a"), choice("0:1", "b")];
    const sent = echoedKey([assistant("m1", stays), user("u", "b")], "m1:0", [
      { key: "0:0", send: "a" },
      { key: "0:1", send: "b" },
    ]);
    expect(choiceState(sent, a as Choice)).toBe("passed");
    expect(choiceState(sent, b as Choice)).toBe("chosen");
  });
});

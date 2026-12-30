// A browser's chats on the screens (the chats spec, rule 55): the lock they show, and the words of a message the store turned back, given back to the box.
import { describe, expect, it } from "vitest";

import { createDraft } from "@/features/chat/draft";
import { lockOf } from "./browser-lock";
import { giveGroupBack, groupDraftFor } from "./group-draft";
import { draftFor, giveBack } from "./person-draft";

const unlock = () => undefined;

describe("a browser's lock", () => {
  it("is there only for a browser's chats while its key page is locked, unlocking while its sheet is up", () => {
    expect(lockOf({ isBrowser: true }, { state: "locked", panel: undefined, unlock })).toEqual({ unlock, isUnlocking: false });
    expect(lockOf({ isBrowser: true }, { state: "locked", panel: "unlock", unlock })?.isUnlocking).toBe(true);
    for (const state of ["unlocked", "empty", "joining", undefined]) {
      expect(lockOf({ isBrowser: true }, { state, panel: undefined, unlock }), String(state)).toBeUndefined();
    }
    // a phone's and the desktop app's chats open with the device: no key page locks them
    expect(lockOf({ isBrowser: false }, { state: "locked", panel: undefined, unlock })).toBeUndefined();
    expect(lockOf({}, { state: "locked", panel: undefined, unlock })).toBeUndefined();
    expect(lockOf(undefined, { state: "locked", panel: undefined, unlock })).toBeUndefined();
  });
});

describe("words the store turned back", () => {
  it("go back in an empty box with the message they answered", () => {
    const draft = { words: createDraft(), answers: undefined as string | undefined };
    giveBack(draft, "See you at 7", "row-1");
    expect(draft.words.get()).toBe("See you at 7");
    expect(draft.answers).toBe("row-1");
  });

  it("go before what was typed since, on a line of their own, and never take the place of another answer", () => {
    const draft = { words: createDraft(), answers: "row-2" as string | undefined };
    draft.words.set("And bring the map");
    giveBack(draft, "See you at 7", "row-1");
    expect(draft.words.get()).toBe("See you at 7\nAnd bring the map");
    expect(draft.answers).toBe("row-2");
  });

  it("are kept in the chat's own draft, so the chat finds them when it is next opened", () => {
    const chats = {} as never;
    giveBack(draftFor(chats, "acct-sam"), "Hi", undefined);
    expect(draftFor(chats, "acct-sam").words.get()).toBe("Hi");
    expect(draftFor(chats, "acct-kim").words.get()).toBe("");
  });

  it("in a group mention again whom they mentioned, each once", () => {
    const groups = {} as never;
    const draft = groupDraftFor(groups, "g.CCCCCCCCCCCCCCCCCCCCCC");
    draft.picked = [{ account: "acct-kim", token: "Kim" }];
    giveGroupBack(draft, "@Kim @Jo ice?", undefined, [
      { account: "acct-kim", token: "Kim" },
      { account: "acct-jo", token: "Jo" },
    ]);
    expect(draft.words.get()).toBe("@Kim @Jo ice?");
    expect(draft.picked.map((each) => each.account)).toEqual(["acct-kim", "acct-jo"]);
  });
});

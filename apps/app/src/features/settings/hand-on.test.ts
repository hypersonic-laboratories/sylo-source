/** Before a deletion the person's groups are handed on, and those that couldn't be are named by the names this phone shows them by. */
import { describe, expect, it } from "vitest";

import type { Groups, GroupsView } from "@/core/chats/face";
import { groupsToHandOn, handOnFromPhoneWords, handOnGroups, saysPhoneHandsOn, unreachedWords } from "./hand-on";

const view: GroupsView = {
  groups: [
    { chat: "g.one", name: "Cottage crew", state: "member", at: 0, unread: 0, alerts: "all", hidden: false },
    { chat: "g.two", state: "member", at: 0, unread: 0, alerts: "all", hidden: false },
  ],
  invites: [],
  isRead: true,
};
const groupsThat = (handOn: Groups["handOn"]): Pick<Groups, "handOn" | "view"> => ({ handOn, view });

describe("handing on before a deletion", () => {
  it("names nothing with no groups, or when every group was handed on", async () => {
    expect(await handOnGroups(undefined)).toEqual([]);
    expect(await handOnGroups(groupsThat(async () => ({ unreached: [] })))).toEqual([]);
  });

  it("names each group it couldn't reach, by its name or as unnamed, each name once", async () => {
    expect(await handOnGroups(groupsThat(async () => ({ unreached: ["g.one", "g.two"] })))).toEqual(["Cottage crew", "Unnamed group"]);
    expect(await handOnGroups(groupsThat(async () => ({ unreached: ["g.two", "g.three"] })))).toEqual(["Unnamed group"]);
  });

  it("names the groups as a whole when the hand-on failed whole, so the person still decides", async () => {
    expect(await handOnGroups(groupsThat(() => Promise.reject(new Error("down"))))).toEqual(["your groups"]);
  });

  it("says that a second hold deletes all the same", () => {
    expect(unreachedWords(["Cottage crew", "Book club"])).toBe(
      "Sylo couldn’t reach Cottage crew and Book club to name a new admin. Hold again to delete your account anyway.",
    );
  });

  it("tries nothing in a browser, whose chats hand on no group, and says the phone does it there, wherever its chats run (rule 55.4)", () => {
    const groups = { ...groupsThat(async () => ({ unreached: [] })) } as Groups;
    const browser = { isBrowser: true, groups };
    expect(groupsToHandOn(browser)).toBeUndefined();
    expect(saysPhoneHandsOn(browser, true)).toBe(true);
    expect(handOnFromPhoneWords()).toContain("delete your account from your phone");
    // a phone hands them on itself, and so does the desktop app where it has groups; the web with no chats says the phone does
    expect(groupsToHandOn({ isBrowser: false, groups })).toBe(groups);
    expect(groupsToHandOn({ groups })).toBe(groups);
    expect(saysPhoneHandsOn({ groups }, true)).toBe(false);
    expect(saysPhoneHandsOn({ groups }, false)).toBe(false);
    expect(saysPhoneHandsOn(undefined, true)).toBe(true);
    expect(saysPhoneHandsOn(undefined, false)).toBe(false);
  });
});

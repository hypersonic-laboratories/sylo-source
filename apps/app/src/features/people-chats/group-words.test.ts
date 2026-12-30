/** Every state of a group has its words, and only those: a row, an invite, a message's place, what stands in the box's place, a step that didn't go. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { GroupStepKind, ListedGroup, OpenGroupView } from "@/core/chats/face";
import { setLocale } from "@/i18n";
import { chatPeople } from "./chat-people";
import {
  alertsLabel,
  eventWords,
  groupLastWords,
  groupLine,
  groupName,
  groupPlaceWords,
  groupRowLine,
  groupSpoken,
  inviteWords,
  leftOutWords,
  listed,
  memberNote,
  notInvitedWords,
  peopleWords,
  sendsNotWords,
  stepWords,
} from "./group-words";

const NOW = new Date(2026, 11, 23, 9, 41).getTime();
const group = (more: Partial<ListedGroup> = {}): ListedGroup => ({
  chat: "g.AAAAAAAAAAAAAAAAAAAAAA",
  name: "Cottage crew",
  state: "member",
  at: new Date(2026, 11, 23, 9, 12).getTime(),
  unread: 0,
  alerts: "all",
  hidden: false,
  ...more,
});

describe("a group's row", () => {
  it("has its name, or says it has none yet", () => {
    expect(groupName(" Cottage crew ")).toBe("Cottage crew");
    expect(groupName(undefined)).toBe("Unnamed group");
  });

  it("says where the person stands once they are out, and how its alerts are when they aren't all", () => {
    expect(groupLine(group())).toBeUndefined();
    expect(groupLine(group({ alerts: "mentions" }))).toBe("Alerts for mentions only");
    expect(groupLine(group({ alerts: "off" }))).toBe("Alerts off");
    expect(groupLine(group({ state: "left" }))).toBe("You left");
    expect(groupLine(group({ state: "removed" }))).toBe("You were taken out");
  });

  it("is heard as a group, with what is new and when", () => {
    expect(groupSpoken(group({ unread: 3 }), NOW)).toBe("Cottage crew, group, 3 new messages, 9:12 AM");
    expect(groupSpoken(group({ at: 0, name: undefined }), NOW)).toBe("Unnamed group, group");
  });
});

describe("a group's newest message on its row", () => {
  const people = chatPeople([{ id: "c-kim", account: "kim", name: "Kim Ortega" }], true);

  it("names its sender as the person knows them, or by their own word, and the person as You", () => {
    expect(groupLastWords({ as: "words", from: "kim", mine: false, words: "And\nice" }, "Kim")).toBe("Kim: And ice");
    expect(groupLastWords({ as: "words", from: "me", mine: true, words: "Noon" }, "")).toBe("You: Noon");
    expect(groupLastWords({ as: "removed", from: "kim", mine: false }, "Kim")).toBe("Kim removed a message");
    expect(groupLastWords({ as: "blocked", from: "kim", mine: false }, "Kim")).toBe("Message from someone you blocked");
    const row = group({ last: { as: "words", from: "priya", mine: false, words: "Hi" }, people: [{ account: "priya", mine: false, ownName: "Priya Rao" }] });
    expect(groupRowLine(row, people)).toBe("~Priya: Hi");
    expect(groupRowLine({ ...row, last: { as: "words", from: "kim", mine: false, words: "Hi" } }, people)).toBe("Kim: Hi");
  });

  it("says the mark of a name that is only its member's word in words, to a screen reader", () => {
    const row = group({ last: { as: "words", from: "priya", mine: false, words: "Hi" }, people: [{ account: "priya", mine: false, ownName: "Priya Rao" }] });
    expect(groupRowLine(row, people, true)).toBe("Priya (as they call themselves): Hi");
  });

  it("says a group the person joined is joining while the join is on its way", () => {
    expect(groupRowLine(group({ state: "invited", joining: true }), people)).toBe("Joining…");
  });

  it("gives way to where the person stands once they are out, and to the alerts before there is one", () => {
    const last = { as: "words" as const, from: "kim", mine: false, words: "Hi" };
    expect(groupRowLine(group({ state: "left", last }), people)).toBe("You left");
    expect(groupRowLine(group({ alerts: "off" }), people)).toBe("Alerts off");
  });
});

describe("what happened in a group", () => {
  const kim = { name: "Kim", mine: false };
  const ben = { name: "~Ben", mine: false };
  const you = { name: "", mine: true };

  it("says who did what to whom, and you for the person", () => {
    expect(eventWords("join", kim, kim)).toBe("Kim joined");
    expect(eventWords("join", you, you)).toBe("You joined");
    expect(eventWords("leave", ben, ben)).toBe("~Ben left");
    expect(eventWords("remove", kim, ben)).toBe("Kim took ~Ben out");
    expect(eventWords("remove", kim, you)).toBe("Kim took you out");
    expect(eventWords("remove", you, ben)).toBe("You took ~Ben out");
    expect(eventWords("rename", kim, kim)).toBe("Kim renamed the group");
    expect(eventWords("admin", kim, ben)).toBe("Kim made ~Ben an admin");
    expect(eventWords("admin", kim, you)).toBe("Kim made you an admin");
  });
});

describe("an invite", () => {
  it("names who invited the person, their contacts in it, and counts the rest", () => {
    expect(inviteWords("Sam", [], 0)).toEqual(["Sam invited you."]);
    expect(inviteWords("Sam", [], 1)).toEqual(["Sam invited you.", "One other person is in it."]);
    expect(inviteWords("Sam", [], 3)).toEqual(["Sam invited you.", "3 other people are in it."]);
    expect(inviteWords("Sam", ["Kim"], 0)).toEqual(["Sam invited you.", "Kim is in it."]);
    expect(inviteWords("Sam", ["Kim", "Priya", "Jo"], 0)).toEqual(["Sam invited you.", "Kim, Priya and Jo are in it."]);
    expect(inviteWords("Sam", ["Kim"], 1)).toEqual(["Sam invited you.", "Kim and one other are in it."]);
    expect(inviteWords("Sam", ["Kim", "Jo"], 2)).toEqual(["Sam invited you.", "Kim, Jo and 2 others are in it."]);
  });

  it("names each one who couldn't be invited", () => {
    expect(notInvitedWords(["Kim", "Jo"])).toBe("Couldn’t invite Kim and Jo.");
  });

  it("joins names as a list does", () => {
    expect(listed([])).toBe("");
    expect(listed(["Kim"])).toBe("Kim");
    expect(listed(["Kim", "Jo"])).toBe("Kim and Jo");
  });
});

describe("in a group", () => {
  it("each place says what stands there", () => {
    const places = ["later", "unchecked", "update", "unopened", "removed", "blocked"] as const;
    expect(places.map((is) => groupPlaceWords({ is, mine: false }, "Kim"))).toEqual([
      "Can’t check this message yet",
      "This message couldn’t be checked",
      "Update Sylo to see this message",
      "Can’t open this message",
      "Kim removed a message",
      "Message from someone you blocked",
    ]);
    expect(groupPlaceWords({ is: "removed", mine: true }, "Kim")).toBe("You removed a message");
  });

  it("each reason nothing may be sent has its words", () => {
    const all: NonNullable<OpenGroupView["sendsNot"]>[] = ["note", "line", "closed", "out", "broken", "update", "waits"];
    const said = all.map((each) => sendsNotWords(each).join(" "));
    expect(said[0]).toBe("Can’t send here yet. Sylo keeps trying.");
    expect(said[2]).toBe("This group was closed. You can still read it.");
    expect(new Set(said).size).toBe(all.length);
  });

  it("says who can't get messages right now, by name for one and by number for more", () => {
    expect(leftOutWords([])).toEqual([]);
    expect(leftOutWords(["Kim"])).toEqual(["Kim can’t get messages right now."]);
    expect(leftOutWords(["Kim", "Jo"])).toEqual(["2 people here can’t get messages right now."]);
  });

  it("says what didn't go, and why where the code tells", () => {
    expect(stepWords("invite", "group_full")).toEqual(["Someone couldn’t be invited.", "A group can have 20 people at most."]);
    expect(stepWords("join", "too_many_groups")).toEqual(["You couldn’t join.", "You’re in 50 groups, the most there can be."]);
    expect(stepWords("rename", "something_new")).toEqual(["The group couldn’t be renamed."]);
    const kinds: GroupStepKind[] = ["make", "invite", "join", "decline", "leave", "remove", "admin", "rename", "name", "card"];
    expect(new Set(kinds.map((kind) => stepWords(kind, "x")[0])).size).toBe(kinds.length);
  });

  it("counts its people, and marks admins, the gone and the left out", () => {
    expect(peopleWords(1)).toBe("1 person");
    expect(peopleWords(5)).toBe("5 people");
    const member = { mine: false, admin: false, gone: false, leftOut: false };
    expect(memberNote(member)).toBeUndefined();
    expect(memberNote({ ...member, admin: true })).toBe("Admin");
    expect(memberNote({ ...member, admin: true, gone: true })).toBe("Not connected any more");
    expect(memberNote({ ...member, leftOut: true })).toBe("Can’t get messages right now");
  });
});

describe.each(["ko", "es"] as const)("in %s", (locale) => {
  beforeAll(() => setLocale(locale));
  afterAll(() => setLocale("en"));

  it("every word of a group is translated", () => {
    const english = new Set([
      "Unnamed group",
      "You left",
      "You were taken out",
      "Sam invited you.",
      "Message from someone you blocked",
      "Can’t open this message",
      "Can’t send here yet.",
      "All",
      "Mentions",
      "Off",
      "5 people",
    ]);
    const said = [
      groupName(undefined),
      groupLine(group({ state: "left" })),
      groupLine(group({ state: "removed" })),
      inviteWords("Sam", [], 0)[0],
      groupPlaceWords({ is: "blocked", mine: false }, "Kim"),
      groupPlaceWords({ is: "unopened", mine: false }, "Kim"),
      sendsNotWords("note")[0],
      alertsLabel("all"),
      alertsLabel("mentions"),
      alertsLabel("off"),
      peopleWords(5),
    ];
    for (const words of said) expect(english.has(words as string)).toBe(false);
  });
});

/** Who is who in a group, what a new group needs, who is proposed as the next admin, and the addresses of a group's screens. */
import { describe, expect, it } from "vitest";

import type { GroupMemberView } from "@/core/chats/face";
import { chatPeople } from "./chat-people";
import { groupHref, groupOf, groupPageHref, groupRef, inviteHref, newGroupHref, seededContacts } from "./group-address";
import {
  asksNextAdmin,
  discName,
  hasPage,
  hasRoom,
  listedPlate,
  mayManage,
  memberFace,
  memberName,
  memberShort,
  memberShortSpoken,
  memberSpoken,
  mustNameNext,
  nameTaken,
  plateOf,
  proposedAdmin,
  showsAsInvite,
} from "./group-people";
import { groupToMake, MOST_PICKED, toggled } from "./new-group";

const people = chatPeople(
  [
    { id: "c-kim", account: "kim", name: "Kim Ortega" },
    { id: "c-jo", account: "jo", name: "Jo Tan" },
  ],
  true,
);
const member = (account: string, more: Partial<GroupMemberView> = {}): GroupMemberView => ({
  account,
  mine: false,
  admin: false,
  since: 5,
  gone: false,
  leftOut: false,
  ...more,
});

describe("a member", () => {
  it("who is a contact goes by the person's name for them, never the one they gave themselves", () => {
    const face = memberFace("kim", "The Real Jo", people);
    expect(memberName(face)).toBe("Kim Ortega");
    expect(memberShort(face)).toBe("Kim");
    expect(face.contact).toBe("c-kim");
  });

  it("who isn't goes by their own name, marked as their own word, also to a screen reader", () => {
    const face = memberFace("priya", "Priya Rao", people);
    expect(memberName(face)).toBe("~Priya Rao");
    expect(memberShort(face)).toBe("~Priya");
    expect(memberSpoken(face)).toBe("Priya Rao, as they call themselves");
    expect(face.contact).toBeUndefined();
  });

  it("with neither is Someone, with no mark", () => {
    expect(memberName(memberFace("x", "  ", people))).toBe("Someone");
  });

  it("is drawn on the plate with contacts first, and never the person or someone gone", () => {
    const view = { members: [member("me", { mine: true }), member("priya", { ownName: "Priya" }), member("gone", { gone: true }), member("jo")] };
    expect(plateOf(view, people).map((face) => face.account)).toEqual(["jo", "priya"]);
  });
});

describe("a group's row", () => {
  it("draws up to three of its people, contacts first, never the person, and nobody before the log is held", () => {
    const listed = [
      { account: "me", mine: true },
      { account: "priya", mine: false, ownName: "Priya" },
      { account: "jo", mine: false },
      { account: "kim", mine: false },
      { account: "zed", mine: false },
    ];
    expect(listedPlate(listed, people).map((face) => face.account)).toEqual(["jo", "kim", "priya"]);
    expect(listedPlate(undefined, people)).toEqual([]);
  });
});

describe("a group's screens", () => {
  const steps = (kind: "join" | "decline" | "invite", failed?: string) => [{ id: "s1", kind, ...(failed === undefined ? {} : { failed }) }];

  it("show an invite as the invite, but not once the person joined and the join waits", () => {
    expect(showsAsInvite({ stand: "invited", steps: [] })).toBe(true);
    expect(showsAsInvite({ stand: "invited", steps: steps("join") })).toBe(false);
    expect(showsAsInvite({ stand: "invited", steps: steps("join", "group_full") })).toBe(true);
    expect(showsAsInvite({ stand: "member", steps: [] })).toBe(false);
  });

  it("have a page for a group the person is in or was in, and none for an invite or one being read", () => {
    expect(["member", "out", "invited", "checking", "making"].map((stand) => hasPage({ stand: stand as "member" }))).toEqual([true, true, false, false, false]);
  });

  it("ask the last admin for the next one, but not in a closed group, which takes no admin", () => {
    const members = [member("me", { mine: true, admin: true }), member("kim")];
    expect(asksNextAdmin({ admin: true, members, closed: false })).toBe(true);
    expect(asksNextAdmin({ admin: true, members, closed: true })).toBe(false);
  });

  it("draw no initials from a name that is only a member's own word, and say its mark in words", () => {
    expect(discName(memberFace("priya", "Kim Ortega", people))).toBeUndefined();
    expect(discName(memberFace("kim", undefined, people))).toBe("Kim Ortega");
    expect(memberShortSpoken(memberFace("priya", "Priya Rao", people))).toBe("Priya (as they call themselves)");
    expect(memberShortSpoken(memberFace("kim", undefined, people))).toBe("Kim");
  });
});

describe("the next admin", () => {
  it("proposed is the one in it longest, never the person or someone gone", () => {
    const members = [
      member("me", { mine: true, admin: true, since: 1 }),
      member("gone", { since: 2, gone: true }),
      member("kim", { since: 9 }),
      member("jo", { since: 4 }),
    ];
    expect(proposedAdmin(members)?.account).toBe("jo");
  });

  it("is asked for only of the only admin, with someone left to take it", () => {
    const me = member("me", { mine: true, admin: true });
    expect(mustNameNext({ admin: true, members: [me, member("kim")] })).toBe(true);
    expect(mustNameNext({ admin: true, members: [me, member("kim", { admin: true })] })).toBe(false);
    expect(mustNameNext({ admin: true, members: [me] })).toBe(false);
    expect(mustNameNext({ admin: false, members: [me, member("kim")] })).toBe(false);
  });
});

describe("what an admin may do", () => {
  it("is nothing in a group with no admin left, closed, or that the person is out of", () => {
    const view = { admin: true, noAdmin: false, closed: false, stand: "member" as const };
    expect(mayManage(view)).toBe(true);
    expect(mayManage({ ...view, noAdmin: true })).toBe(false);
    expect(mayManage({ ...view, closed: true })).toBe(false);
    expect(mayManage({ ...view, stand: "out" })).toBe(false);
  });

  it("invites while members and open invites are under 20", () => {
    const members = Array.from({ length: 18 }, (_, n) => member(`m${n}`));
    expect(hasRoom({ members, invited: [{ account: "a", by: "m0", at: 0 }] })).toBe(true);
    expect(
      hasRoom({
        members,
        invited: [
          { account: "a", by: "m0", at: 0 },
          { account: "b", by: "m0", at: 0 },
        ],
      }),
    ).toBe(false);
  });
});

describe("a new group", () => {
  it("needs a name, the person's own name and one to 19 contacts", () => {
    expect(groupToMake({ name: " Cottage  crew ", me: "Hamed", picked: ["kim"] })).toEqual({ name: "Cottage crew", me: "Hamed", invite: ["kim"] });
    expect(groupToMake({ name: "", me: "Hamed", picked: ["kim"] })).toBeUndefined();
    expect(groupToMake({ name: "Crew", me: " ", picked: ["kim"] })).toBeUndefined();
    expect(groupToMake({ name: "Crew", me: "Hamed", picked: [] })).toBeUndefined();
    expect(groupToMake({ name: "x".repeat(65), me: "Hamed", picked: ["kim"] })).toBeUndefined();
  });

  it("takes no more than 19 picks", () => {
    const full = Array.from({ length: MOST_PICKED }, (_, n) => `p${n}`);
    expect(toggled(full, "one more")).toBe(full);
    expect(toggled(full, "p0")).toHaveLength(MOST_PICKED - 1);
    expect(toggled(["a"], "b")).toEqual(["a", "b"]);
  });

  it("takes a name of 1 to 64 characters as a person counts them", () => {
    expect(nameTaken("😀".repeat(64))).toBe("😀".repeat(64));
    expect(nameTaken("😀".repeat(65))).toBeUndefined();
  });
});

describe("a group's addresses", () => {
  const chat = "g.AAAAAAAAAAAAAAAAAAAAAA";

  it("carry the group's random part alone, and lead back to it", () => {
    expect(groupRef(chat)).toBe("AAAAAAAAAAAAAAAAAAAAAA");
    expect(groupHref(chat)).toBe("/chats/groups/AAAAAAAAAAAAAAAAAAAAAA");
    expect(groupPageHref(chat)).toBe("/chats/groups/page/AAAAAAAAAAAAAAAAAAAAAA");
    expect(inviteHref(chat)).toBe("/chats/groups/invite/AAAAAAAAAAAAAAAAAAAAAA");
    expect(groupOf("AAAAAAAAAAAAAAAAAAAAAA")).toBe(chat);
  });

  it("name no group for anything else", () => {
    expect(groupOf("short")).toBeUndefined();
    expect(groupOf("chat-1")).toBeUndefined();
    expect(groupRef("kim")).toBeUndefined();
  });

  it("seed a new group with contact ids, never accounts, each once", () => {
    expect(newGroupHref({ name: "Crew", contacts: ["c-kim", "c-jo"] })).toEqual({
      pathname: "/chats/groups/new",
      params: { name: "Crew", with: "c-kim,c-jo" },
    });
    expect(newGroupHref({ name: " ", contacts: [] })).toEqual({ pathname: "/chats/groups/new", params: {} });
    expect(seededContacts("c-kim,c-jo,c-kim,")).toEqual(["c-kim", "c-jo"]);
    expect(seededContacts(undefined)).toEqual([]);
  });
});

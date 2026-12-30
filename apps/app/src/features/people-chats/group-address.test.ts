/** A group's addresses and the one a tapped group alert opens (core/notifications/notice-link.ts): the same screen, by the group's id alone. */
import { describe, expect, it } from "vitest";
import { GROUPS_ROUTE, routeNoticeLink } from "@/core/notifications/notice-link";
import { groupHref, groupOf, groupRef } from "./group-address";

describe("a group's address", () => {
  it("is its id, which a tapped alert of the group opens at the group's own screen", () => {
    const ref = "G".repeat(22);
    const chat = `g.${ref}`;
    expect([groupRef(chat), groupOf(ref)]).toEqual([ref, chat]);
    expect(routeNoticeLink(`sylo://notice?k=chat&g=${ref}`, () => undefined)).toBe(String(groupHref(chat)));
    expect(String(groupHref(chat))).toBe(`${GROUPS_ROUTE}/${ref}`);
  });
});

import { describe, expect, it } from "vitest";
import { trailingCircles } from "./header-circles";

describe("trailingCircles", () => {
  it("gives a side chat two circles, helpers then ⋯, however many it is handed", () => {
    expect(trailingCircles({ more: true, helpers: true, chats: true, newChat: true })).toEqual(["helpers", "more"]);
    expect(trailingCircles({ more: true })).toEqual(["more"]);
    expect(trailingCircles({ more: true, helpers: true, chats: true })).toHaveLength(2);
  });

  it("keeps the main chat's circles in order", () => {
    expect(trailingCircles({ helpers: true, chats: true })).toEqual(["helpers", "chats"]);
    expect(trailingCircles({ helpers: true, newChat: true })).toEqual(["helpers", "new"]);
    expect(trailingCircles({ helpers: true })).toEqual(["helpers"]);
    expect(trailingCircles({})).toEqual([]);
    expect(trailingCircles({ helpers: true, moreHelpers: true, newChat: true })).toEqual(["helpers", "helpers2", "new"]);
    expect(trailingCircles({ more: true, helpers: true, moreHelpers: true })).toEqual(["helpers", "helpers2", "more"]);
  });
});

import { describe, expect, it } from "vitest";

import { causeOf, clears, type Line } from "./add-line";

const line = (cause: Line["cause"]): Line => ({ text: "words", cause });

describe("the add sheet's line and its cause", () => {
  it.each(["offline", "no_connection", "unavailable"] as const)("clears a %s line when the link is up, and keeps it while it is down", (cause) => {
    expect(clears(line(cause), true)).toBe(true);
    expect(clears(line(cause), false)).toBe(false);
  });

  it.each(["too_big", "limit_reached", "progress", "other"] as const)("keeps a %s line whatever the link does", (cause) => {
    expect(clears(line(cause), true)).toBe(false);
    expect(clears(line(cause), false)).toBe(false);
  });

  it("names the cause of a refusal's code, and any other as other", () => {
    expect(causeOf("offline")).toBe("offline");
    expect(causeOf("no_connection")).toBe("no_connection");
    expect(causeOf("unavailable")).toBe("unavailable");
    expect(causeOf("too_large")).toBe("too_big");
    expect(causeOf("too_big")).toBe("too_big");
    expect(causeOf("limit_reached")).toBe("limit_reached");
    expect(causeOf("unreadable")).toBe("other");
  });
});

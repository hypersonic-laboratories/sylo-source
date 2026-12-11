// What the store lets go: an idea after 60 days, a turned-down one only after 180, so a no is remembered and the idea is not made again.
import { describe, expect, it } from "vitest";
import { IDEAS_KEEP_MAX, releasedIdeas } from "./idea-store.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 27);
const place = (id: string, days: number, state?: "dismissed" | "open") => ({ id, at: NOW - days * DAY, ...(state === undefined ? {} : { state }) });

describe("releasedIdeas", () => {
  it("lets an idea go at 60 days and a turned-down one at 180", () => {
    const places = [
      place("open-59", 59, "open"),
      place("open-61", 61, "open"),
      place("no-100", 100, "dismissed"),
      place("no-179", 179, "dismissed"),
      place("no-181", 181, "dismissed"),
    ];
    expect(releasedIdeas(places, NOW).sort()).toEqual(["no-181", "open-61"]);
  });

  it("holds the newest of the rest to the most the store keeps, a turned-down idea counting with them", () => {
    const places = Array.from({ length: IDEAS_KEEP_MAX + 2 }, (_, n) =>
      place(`i${String(n).padStart(4, "0")}`, 1 + n / 1000, n % 2 === 0 ? "dismissed" : "open"),
    );
    expect(releasedIdeas(places, NOW)).toHaveLength(2);
  });
});

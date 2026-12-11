// What the export takes of the place your Sylo holds (client protocol, rule 994): it rides on the routine that uses it, with whether the network guessed it.
import { describe, expect, it } from "vitest";

import type { ChatSnapshot } from "../chat/store.ts";
import { shownOf } from "./shown.ts";

const routine = (id: string, extra: object = {}) => ({
  routine: id,
  title: id,
  schedule: { tz: "UTC", at: [450] },
  scopes: [{ scope: "core", epoch: 1 }],
  root: "root",
  intent: "intent",
  exp: 1,
  state: "active",
  ...extra,
});

const snapshot = (routines: readonly object[]) =>
  ({
    routines: { type: "routines", routines },
    threads: new Map(),
    items: [],
    erasing: new Set(),
    erased: new Set(),
    erasures: new Map(),
    runs: [],
  }) as unknown as ChatSnapshot;

describe("the export's routines", () => {
  it("carry the place the Morning plan uses and whose word it is, and no other routine one", () => {
    const shown = shownOf(snapshot([routine("Morning plan", { place: { text: "Oakland, California, United States", by: "network" } }), routine("Heads-up")]));
    expect(shown.routines?.[0]).toMatchObject({ title: "Morning plan", place: { text: "Oakland, California, United States", by: "network" } });
    expect(shown.routines?.[1]).not.toHaveProperty("place");
  });

  it("say it is the person's own when it is", () => {
    const shown = shownOf(snapshot([routine("Morning plan", { place: { text: "Lisbon, Portugal", by: "you" } })]));
    expect(shown.routines?.[0]?.place).toEqual({ text: "Lisbon, Portugal", by: "you" });
  });
});

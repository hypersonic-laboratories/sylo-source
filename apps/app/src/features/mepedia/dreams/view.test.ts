import { describe, expect, test } from "vitest";

import { sampleCards } from "./sample";
import type { DreamsState } from "./source";
import { dreamsSaid, dreamsView } from "./view";

const STATUSES = ["open", "answering", "gone", "offline", "older"] as const;
const FORBIDDEN = /\b(AI|assistant|agent|bot|machine)\b|[—–]|--/iu;

describe("the words of the nightly tidy's cards", () => {
  test("the group is titled with the person's Sylo, and the footer says nothing is filed before a keep", () => {
    const view = dreamsView({ cards: sampleCards() }, "Juno");
    expect(view.title).toBe("While you slept, Juno tidied your Mepedia");
    expect(dreamsView({ cards: sampleCards() }, "Sylo").title).toBe("While you slept, your Sylo tidied your Mepedia");
    expect(view.footer).toBe("Nothing is filed until you keep it.");
  });

  test("a card shows your Sylo's own title and detail, with Keep and Drop that name the card", () => {
    const [page] = dreamsView({ cards: sampleCards() }, "Juno").cards;
    expect(page?.title).toBe("A page for Maple Street Clinic");
    expect(page?.detail).toBe("From 3 things noted");
    expect(page?.keep).toEqual({ label: "Keep", accessibilityLabel: "Keep: A page for Maple Street Clinic", hint: "Files it in your Mepedia" });
    expect(page?.drop.label).toBe("Drop");
    expect(page?.drop.accessibilityLabel).toBe("Drop: A page for Maple Street Clinic");
    expect(page?.canAnswer).toBe(true);
    expect(page?.line).toBeUndefined();
  });

  test("an answer on its way is busy and cannot be pressed again; a gone card cannot be pressed at all", () => {
    const base = sampleCards()[0];
    if (base === undefined) throw new Error("no sample card");
    const of = (status: (typeof STATUSES)[number]) => dreamsView({ cards: [{ ...base, status }] }, "Juno").cards[0];
    expect(of("answering")).toMatchObject({ busy: true, canAnswer: false });
    expect(of("gone")).toMatchObject({ busy: false, canAnswer: false });
    expect(of("offline")).toMatchObject({ busy: false, canAnswer: true });
  });

  test("no word anywhere is a label for the being, an AI label or a dash", () => {
    const base = sampleCards()[0];
    if (base === undefined) throw new Error("no sample card");
    const state: DreamsState = { cards: STATUSES.map((status) => ({ ...base, status })) };
    const view = dreamsView(state, "Juno");
    const words = [
      view.title,
      view.footer,
      dreamsSaid("kept"),
      dreamsSaid("dropped"),
      ...view.cards.flatMap((card) => [card.keep.label, card.keep.hint, card.drop.label, card.drop.hint, card.line ?? ""]),
    ];
    for (const line of words) expect(line).not.toMatch(FORBIDDEN);
  });
});

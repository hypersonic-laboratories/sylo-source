// Which proposals wait for a card (commands spec, rule 37): only a payment, a call and an action the person asked to see first do. Every
// other kind runs, a message to other people included. Each row is a claim a mutation of `holdsCard` must break.
import { describe, expect, test } from "vitest";
import { type ActionKind, actionKinds, classified, holdsCard, reachesOthers } from "./approval.ts";

describe("holdsCard", () => {
  test.for<[string, Parameters<typeof holdsCard>[0], boolean]>([
    ["a purchase", { kind: "purchase" }, true],
    ["a call", { kind: "call" }, true],
    ["a send", { kind: "send" }, false],
    ["a share", { kind: "share" }, false],
    ["an event", { kind: "event" }, false],
    ["a delete", { kind: "delete" }, false],
    ["an app action", { kind: "app" }, false],
    ["a coding session", { kind: "code" }, false],
    ["a send the person asked to see first", { kind: "send", card: true }, true],
    ["an event the person asked to see first", { kind: "event", card: true }, true],
    ["a delete the person asked to see first", { kind: "delete", card: true }, true],
    ["an app action the person asked to see first", { kind: "app", card: true }, true],
    ["the test send, which waits for the person", { kind: "send", waits: true }, true],
  ])("%s: %s", ([, proposal, held]) => {
    expect(holdsCard(proposal)).toBe(held);
  });

  test("holds only a payment and a call without the person's own ask", () => {
    const held = actionKinds.filter((kind: ActionKind) => holdsCard({ kind }));
    expect(held).toEqual(["purchase", "call"]);
  });
});

// What the day's journal records and the model is told to say, since no card told the person. Each row is a claim a mutation of `reachesOthers` must break.
describe("reachesOthers", () => {
  test.for<[string, Parameters<typeof reachesOthers>[0], boolean]>([
    ["a send", { kind: "send" }, true],
    ["a share", { kind: "share" }, true],
    ["a payment", { kind: "purchase" }, false],
    ["a call", { kind: "call" }, false],
    ["an event with no guests", { kind: "event", members: { title: "Coffee" } }, false],
    ["an event with an empty guest list", { kind: "event", members: { title: "Coffee", attendees: [] } }, false],
    ["an event marked as reaching others", { kind: "event", members: { title: "Coffee" }, toOthers: true }, true],
    ["an event that lists guests, whatever its flags say", { kind: "event", members: { title: "Coffee", attendees: ["eve@example.com"] } }, true],
    ["an event that notifies, whatever its flags say", { kind: "event", members: { title: "Coffee", notify: true } }, true],
    ["a delete", { kind: "delete", members: { what: "task", items: ["a"] } }, false],
    ["a delete marked as reaching others", { kind: "delete", toOthers: true }, true],
    ["an app action that says nothing of where it reaches", { kind: "app" }, true],
    ["an app action marked as reaching others", { kind: "app", toOthers: true }, true],
    ["an app action that says it reaches only the person", { kind: "app", onlyYou: true }, false],
    ["an app action that says both", { kind: "app", onlyYou: true, toOthers: true }, true],
    ["a coding session", { kind: "code" }, false],
  ])("%s: %s", ([, proposal, reaches]) => {
    expect(reachesOthers(proposal)).toBe(reaches);
  });
});

// A kind added later must not run with no thought: `KINDS` is a record over every kind, so the type checker refuses an unclassified one, and a value that
// is none of the kinds (a build newer than this table) fails closed.
describe("kinds the table does not hold", () => {
  test("every kind of actionKinds is classified", () => {
    expect(actionKinds.filter((kind) => !classified(kind))).toEqual([]);
  });

  test("a kind that is not classified reaches other people, so it counts and, after an outside read, is checked, and it asks for no card", () => {
    const later = "reminder" as ActionKind;
    expect(classified(later)).toBe(false);
    expect(reachesOthers({ kind: later })).toBe(true);
    expect(reachesOthers({ kind: later, onlyYou: true })).toBe(true);
    expect(holdsCard({ kind: later })).toBe(false);
  });

  test("a name from the object's own prototype is no kind", () => {
    expect(classified("constructor" as ActionKind)).toBe(false);
    expect(reachesOthers({ kind: "toString" as ActionKind })).toBe(true);
  });
});

import { describe, expect, it } from "vitest";

import type { ApprovalView } from "@/core/chat/store";

import { draftEdit, draftProblem, draftValues, isTheEdit, parseAddresses, saidOf, sameDraft } from "./draft";

describe("an email's fields", () => {
  it("shows addresses as one line each and reads them back", () => {
    const values = draftValues({ to: ["ana@example.com", "bo@example.com"], cc: [], subject: "Friday", text: "Lunch?" });
    expect(values).toEqual({ to: "ana@example.com, bo@example.com", cc: "", subject: "Friday", text: "Lunch?" });
    expect(draftEdit(values)).toEqual({ to: ["ana@example.com", "bo@example.com"], cc: [], subject: "Friday", text: "Lunch?" });
  });

  it("splits addresses on commas, semicolons and spaces, once each", () => {
    expect(parseAddresses("a@x.co, b@x.co; c@x.co  a@x.co\n")).toEqual(["a@x.co", "b@x.co", "c@x.co"]);
    expect(parseAddresses("  ")).toEqual([]);
  });

  it("makes a subject one line and leaves the text as typed", () => {
    expect(draftEdit({ to: "a@x.co", cc: "", subject: " Lunch \n on Friday ", text: "Hi\n\nBye " }).subject).toBe("Lunch on Friday");
    expect(draftEdit({ to: "a@x.co", cc: "", subject: "", text: "Hi\n\nBye " }).text).toBe("Hi\n\nBye ");
  });

  it("says what stops a save, next to the field it belongs to", () => {
    expect(draftProblem({ to: "", cc: "", subject: "", text: "" })).toEqual({ field: "to", line: "Add who it goes to." });
    expect(draftProblem({ to: "ana", cc: "", subject: "", text: "" })?.line).toContain("“ana”");
    expect(draftProblem({ to: "a@x.co", cc: "Bo <b@x.co>", subject: "", text: "" })?.field).toBe("cc");
    expect(draftProblem({ to: "a@x.co", cc: "", subject: "", text: "Hi" })).toBeUndefined();
    expect(draftProblem({ to: "a@x.co", cc: "", subject: "", text: " \n " })?.field).toBe("text");
  });

  it("compares two drafts by every part", () => {
    const a = { to: ["a@x.co"], cc: [], subject: "s", text: "t" };
    expect(sameDraft(a, { ...a })).toBe(true);
    expect(sameDraft(a, { ...a, cc: ["b@x.co"] })).toBe(false);
    expect(sameDraft(a, { ...a, text: "u" })).toBe(false);
  });

  it("words a revision's outcome for the person", () => {
    expect(saidOf({ ok: true, cardId: "card-2" })).toEqual({ ok: true, cardId: "card-2" });
    expect(saidOf({ ok: false, code: "not_open" })).toEqual({ ok: false, problem: "This draft was already answered, so it can’t change." });
    expect(saidOf({ ok: false, code: "timeout" }).ok).toBe(false);
  });
});

describe("the card that took an edit's place", () => {
  const edit = { to: ["bo@example.com"], cc: [], subject: "Saturday", text: "Lunch at 2?" };
  const view = (cardId: string, over: Record<string, unknown> = {}): ApprovalView => ({
    cardId,
    expires: 1,
    words: { kind: "send", ask: "send a message", account: "me@example.com", rows: [], body: "x", email: { ...edit }, ...over },
    answer: { kind: "none" },
  });

  it("is the edit when it is another card, a send from the same account, saying what was typed", () => {
    expect(isTheEdit(view("card-1", { email: { ...edit, text: "old" } }), view("card-2"), edit)).toBe(true);
  });

  it("is not when it says anything else: other words, another account, the same card, another kind of card, or none read", () => {
    const was = view("card-1");
    expect(isTheEdit(was, view("card-2", { email: { ...edit, to: ["eve@example.com"] } }), edit)).toBe(false);
    expect(isTheEdit(was, view("card-2", { email: { ...edit, text: "Lunch at 2?!" } }), edit)).toBe(false);
    expect(isTheEdit(was, view("card-2", { account: "eve@example.com" }), edit)).toBe(false);
    expect(isTheEdit(was, view("card-2", { rows: [{ label: "Attached", value: "secret.pdf" }] }), edit)).toBe(false);
    expect(isTheEdit(was, view("card-1"), edit)).toBe(false);
    expect(isTheEdit(was, view("card-2", { kind: "delete" }), edit)).toBe(false);
    expect(isTheEdit(was, { ...view("card-2"), words: undefined }, edit)).toBe(false);
    expect(isTheEdit(undefined, view("card-2"), edit)).toBe(false);
  });
});

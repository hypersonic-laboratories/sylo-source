// Lab: the intake call marks an item whose answer should fit the person ("fits"), with the domain it is about, and a keep entry of a taste
// carries its trait. A model reads the meaning; code only reads the plan's JSON, so a mark the call left out is no mark.
import { describe, expect, it } from "vitest";
import { readPlan } from "./intake.ts";

const planOf = (item: Record<string, unknown>) =>
  readPlan(JSON.stringify({ ack: "", items: [{ words: "any advice?", route: "answer", wants: "know", ...item }] }));

describe("the intake plan's fits mark", () => {
  // Break: the reader drops a member it does not know, so the turn never learns the ask wants advice that fits them.
  it("reads fits and the domain from the call's JSON", () => {
    const item = planOf({ words: "my chocolate chip cookies need something extra, any advice?", fits: true, domain: "Food" })?.items[0] as
      | Record<string, unknown>
      | undefined;
    expect(item?.fits).toBe(true);
    expect(item?.domain).toBe("Food");
  });

  it("is absent when the call left it out, and a domain not on the list is dropped while the mark stands", () => {
    expect((planOf({})?.items[0] as Record<string, unknown> | undefined)?.fits).toBeUndefined();
    const odd = planOf({ fits: true, domain: "Desserts" })?.items[0] as Record<string, unknown> | undefined;
    expect(odd?.fits).toBe(true);
    expect(odd?.domain).toBeUndefined();
    // Only true is a mark: anything else is read as none.
    expect((planOf({ fits: "yes" })?.items[0] as Record<string, unknown> | undefined)?.fits).toBeUndefined();
  });

  // Break: a keep entry's trait is dropped by the reader, so a taste said in chat is kept with no kind.
  it("reads a keep entry's trait, and drops one of no known kind", () => {
    const plan = planOf({
      words: "I wind down by 9:30",
      wants: undefined,
      keep: [
        { fact: "{user} winds down by 9:30.", quote: "I wind down by 9:30", trait: { kind: "constraint", domain: "Home" } },
        { fact: "{user} loves salsa dancing.", quote: "I love salsa dancing", trait: { kind: "obsession" } },
      ],
    });
    const keep = (plan?.items[0] as { readonly keep?: readonly Record<string, unknown>[] } | undefined)?.keep;
    expect(keep?.[0]?.trait).toEqual({ kind: "constraint", domain: "Home" });
    expect(keep?.[1]?.fact).toBe("{user} loves salsa dancing.");
    expect(keep?.[1]?.trait).toBeUndefined();
  });
});

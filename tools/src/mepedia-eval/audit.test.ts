import { describe, expect, it } from "vitest";
import type { Chat, Reply } from "../ingest-eval/model.ts";
import { auditArticle } from "./audit.ts";

const ARTICLE = "Lisbon is the capital of Portugal, where Noor lived.[^n4] She moved there in 2019.[^n5]";
const NOTES = [
  { id: 4, version: 1, text: "Noor lived in Lisbon." },
  { id: 5, version: 1, text: "Noor moved to Lisbon in 2019." },
];

/** A judge that keeps what it was sent and answers every sentence supported. */
function judge(): { readonly seen: string[]; readonly call: (chat: Chat) => Promise<Reply> } {
  const seen: string[] = [];
  return {
    seen,
    call: async (chat) => {
      seen.push(chat.user);
      return {
        text: JSON.stringify({
          r: [
            { i: "s1", v: "s" },
            { i: "s2", v: "s" },
          ],
        }),
        costUsd: 0,
        ms: 0,
      };
    },
  };
}

describe("the audit reads a public page's first sentence against the identity it was given", () => {
  it("hands the judge the identity as a source the first sentence alone cites", async () => {
    const model = judge();
    await auditArticle(ARTICLE, { notes: NOTES }, model.call, { name: "Noor" }, { subject: "Lisbon", text: "the capital of Portugal" });
    const sent = model.seen.join("\n");
    expect(sent).toContain("Lisbon is the capital of Portugal.");
    expect(sent).toMatch(/"id":"s1","text":"[^"]*","refs":\["n0","n4"\]/u);
    expect(sent).toMatch(/"id":"s2","text":"[^"]*","refs":\["n5"\]/u);
  });

  it("gives no such source to a page that had no identity", async () => {
    const model = judge();
    await auditArticle(ARTICLE, { notes: NOTES }, model.call, { name: "Noor" });
    expect(model.seen.join("\n")).not.toContain('"n0"');
  });
});

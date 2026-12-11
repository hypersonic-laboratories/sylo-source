import { describe, expect, it } from "vitest";
import { type MailEdit, mailEditOf, reviseSend } from "./mail-revise.ts";

const members = { to: ["ana@example.com"], cc: ["bo@example.com"], subject: "Friday", text: "Lunch at 1?", reply: "18c0000000000001" } as const;
const edit: MailEdit = { to: ["ana@example.com"], cc: ["bo@example.com"], subject: "Friday", text: "Lunch at 1?" };

describe("revising an email's action members", () => {
  it("reads the members as the card holds them", () => {
    expect(mailEditOf(members)).toEqual(edit);
    expect(mailEditOf({ to: ["ana@example.com"], text: "x" })).toEqual({ to: ["ana@example.com"], cc: [], subject: "", text: "x" });
  });

  it("puts the person's words in, keeps what it doesn't touch, and drops a cc that was emptied", () => {
    const revised = reviseSend(members, { ...edit, to: ["cy@example.com"], cc: [], subject: "Saturday", text: "2?" });
    expect(revised).toEqual({
      ok: true,
      members: { reply: "18c0000000000001", to: ["cy@example.com"], subject: "Saturday", text: "2?" },
      edit: { to: ["cy@example.com"], cc: [], subject: "Saturday", text: "2?" },
    });
  });

  it("says when nothing changed", () => {
    expect(reviseSend(members, edit)).toEqual({ ok: false, code: "unchanged" });
  });

  it.each([
    ["no recipient", { ...edit, to: [] }],
    ["a name with the address", { ...edit, to: ["Ana <ana@example.com>"] }],
    ["an address twice", { ...edit, to: ["ana@example.com", "ana@example.com"] }],
    ["a bad cc", { ...edit, cc: ["nobody"] }],
    ["twenty-one recipients", { ...edit, to: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) }],
    ["a subject of two lines", { ...edit, subject: "one\ntwo" }],
    ["a subject of 201 characters", { ...edit, subject: "s".repeat(201) }],
    ["a text over the limit", { ...edit, text: "t".repeat(20_001) }],
    ["no text, which the send would refuse after the yes", { ...edit, text: "" }],
  ])("refuses %s", (_name, bad) => {
    expect(reviseSend(members, bad)).toEqual({ ok: false, code: "invalid_message" });
  });

  it("takes the longest message the command takes, and no subject at all", () => {
    expect(reviseSend(members, { ...edit, subject: "", text: "t".repeat(20_000) }).ok).toBe(true);
  });
});

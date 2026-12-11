// Reply All as a mail client fills it in, from the headers of the message answered (the commands spec, rule 72).
import { describe, expect, test } from "vitest";
import { replyAllOf } from "./reply-all.ts";

const read = (parts: Partial<Parameters<typeof replyAllOf>[1]>) => ({ from: [], replyTo: [], to: [], cc: [], ...parts });

describe("replyAllOf", () => {
  test("answers the sender, copies the rest of To and Cc, and leaves the person off both", () => {
    expect(
      replyAllOf(
        "me@example.com",
        read({ from: ["sarah@example.com"], to: ["me@example.com", "kostas@example.com"], cc: ["sean@example.com", "sarah@example.com"] }),
      ),
    ).toEqual({
      to: ["sarah@example.com"],
      cc: ["kostas@example.com", "sean@example.com"],
    });
  });

  test("knows the person by the address in a decorated account label", () => {
    expect(replyAllOf("Jack Kim <Me@Example.com>", read({ from: ["sarah@example.com"], to: ["me@example.com"] }))).toEqual({
      to: ["sarah@example.com"],
      cc: [],
    });
  });

  test("goes to Reply-To when the sender asked, and to the people a message the person sent went to", () => {
    expect(replyAllOf("me@example.com", read({ from: ["lee@example.com"], replyTo: ["lee.reply@example.com"], to: ["me@example.com"] }))).toEqual({
      to: ["lee.reply@example.com"],
      cc: [],
    });
    expect(replyAllOf("me@example.com", read({ from: ["me@example.com"], to: ["ana@example.com"], cc: ["bo@example.com"] }))).toEqual({
      to: ["ana@example.com"],
      cc: ["bo@example.com"],
    });
  });
});

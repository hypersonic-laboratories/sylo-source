import { describe, expect, it } from "vitest";
import { asksDraftOnly, IdStream, withoutRunIds } from "./reply-facts.ts";

describe("run ids", () => {
  it("are taken out of whole text and of any piecing of a stream, with the space after", () => {
    const text = "Run r0123456789abcdef started and 0a1b2c3d-0000-4000-8000-000000000001 too, see a3 and c1.";
    expect(withoutRunIds(text)).toBe("Run started and too, see a3 and c1.");
    for (const size of [1, 2, 3, 7, 11, 100]) {
      const stream = new IdStream();
      let out = "";
      for (let at = 0; at < text.length; at += size) {
        out += stream.push(text.slice(at, at + size));
      }
      expect(out + stream.flush(), `pieces of ${size}`).toBe(withoutRunIds(text));
    }
  });
});

describe("a draft asked for alone", () => {
  it("is read from the person's own words", () => {
    for (const said of [
      "write a 2 line text to my landlord saying rent will be 3 days late. don't send anything, just give me the text",
      "draft a reply to Sam, only the message",
      "birthday caption for mum, just the caption",
      "email to HR about leave, wording only",
    ]) {
      expect(asksDraftOnly(said), said).toBe(true);
    }
    for (const said of [
      "write a text to my landlord saying rent is late",
      "just text me when it's done",
      "is the message only for Sam",
      "I just got a text from mum",
      "just send the email to Bob",
      "can you just show me the email from Dana?",
      "did Sam just write a reply?",
      "just give me a text when you're done",
      "Is this email only, or do they take calls?",
    ]) {
      expect(asksDraftOnly(said), said).toBe(false);
    }
  });
});

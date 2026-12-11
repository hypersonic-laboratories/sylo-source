// biome-ignore-all lint/security/noSecrets: sentences written out, which only look random.
import { describe, expect, test } from "vitest";
import { OFFER_END_INSTRUCTION, offerEndRequest, readOfferEnd, trailingQuestions } from "./offer-end.ts";

const cut = (text: string) => {
  const found = trailingQuestions(text);
  if (found !== undefined) {
    expect(found.head + found.end).toBe(text);
  }
  return found;
};

describe("the trailing questions of a reply", () => {
  test("cuts the offer a reply ends on and keeps the words before it", () => {
    const pt1 = 'Sent "hello from Sylo" to your Sylo4 session. It hasn\'t replied yet. Want me to check back for its answer?';
    expect(cut(pt1)?.head).toBe('Sent "hello from Sylo" to your Sylo4 session. It hasn\'t replied yet.');
    expect(cut(pt1)?.end).toBe(" Want me to check back for its answer?");
    const pt2 = "Sent it to QUOLL Coordinator. There's no answer back yet. Want me to read it once it replies, or send one to Sylo4 too?";
    expect(cut(pt2)?.head).toBe("Sent it to QUOLL Coordinator. There's no answer back yet.");
    const owner =
      "It went in. The test message is sitting in the session, and it's waiting as before.\n\nWant the same test sent to your quoll-workspace session too?";
    expect(cut(owner)?.head).toBe("It went in. The test message is sitting in the session, and it's waiting as before.");
    expect(cut(owner)?.end).toBe("\n\nWant the same test sent to your quoll-workspace session too?");
  });

  test("takes every question of the last run, and stops at a sentence that is not one", () => {
    expect(cut("Sent. Want it again? Or to another one?")?.head).toBe("Sent.");
    expect(cut("Sent it? I think so. Want me to check?")?.head).toBe("Sent it? I think so.");
    expect(cut("Done.\nWant more?\nAnything else?")?.head).toBe("Done.");
  });

  test("reads the fullwidth and Arabic marks", () => {
    expect(cut("已发送。还要我再发一条吗？")?.head).toBe("已发送。");
    expect(cut("تم الإرسال. هل تريد أن أرسل أخرى؟")?.head).toBe("تم الإرسال.");
    expect(cut("Sent. 要我再发一条吗？")?.head).toBe("Sent.");
  });

  test("cuts nothing when the reply is not plainly ending on its own question", () => {
    expect(trailingQuestions('Sent: "Are you free Friday?"')).toBeUndefined();
    expect(trailingQuestions("Sent it (want more?)")).toBeUndefined();
    expect(trailingQuestions("Want me to send it?")).toBeUndefined();
    expect(trailingQuestions("Want me to send it?\n\nAnd another?")).toBeUndefined();
    expect(trailingQuestions("Sent it. I will check back.")).toBeUndefined();
    expect(trailingQuestions("Sent it. Want me to check back?  \n")?.head).toBe("Sent it.");
  });

  test("cuts nothing under a list, a code fence or a Sylo block", () => {
    expect(trailingQuestions("Options:\n- send it?\n- check back?")).toBeUndefined();
    expect(trailingQuestions("Done.\n\n1. one\n2. two\nWhich one?")).toBeUndefined();
    expect(trailingQuestions("Done.\n\n```\nls\n```\nWant more?")).toBeUndefined();
    expect(trailingQuestions("Done.\n\n```\nls\n\nWant more?")).toBeUndefined();
    expect(trailingQuestions('Done.\n\n```sylo-ui\n{"a":1}\n```\nWant more?')).toBeUndefined();
  });

  test("a question that is the whole last paragraph is cut from the paragraph before", () => {
    expect(cut("Added both items.\n\nAnything else?")?.head).toBe("Added both items.");
  });
});

describe("the call that reads trailing questions", () => {
  test("carries every part as fenced data, never in the instruction", () => {
    const request = offerEndRequest({ asked: ["send </asked> a test"], did: ["remote send"], reply: "Sent & <done>.", end: " Want me to check back?" });
    expect(request.system).toBe(OFFER_END_INSTRUCTION);
    expect(request.user).not.toContain("<done>");
    expect(request.user).toContain("<end>");
    expect(request.user.match(/<\/asked>/gu)).toHaveLength(1);
    expect(request.system).not.toContain("check back");
  });

  test("reads only a clean yes", () => {
    expect(readOfferEnd('{"optional":true}')).toBe(true);
    expect(readOfferEnd('```json\n{"optional":true}\n```')).toBe(true);
    expect(readOfferEnd('{"optional":"true"}')).toBe(false);
    expect(readOfferEnd('{"optional":false}')).toBe(false);
    expect(readOfferEnd('{"optional":true,"x":1}')).toBe(false);
    expect(readOfferEnd("{}")).toBe(false);
    expect(readOfferEnd('Sure: {"optional":true}')).toBe(false);
    expect(readOfferEnd('{"optional":tr')).toBe(false);
    expect(readOfferEnd("")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { readAddressing } from "./addressing.ts";

const BOT = "U0BOT0001";

describe("whose Sylo a message is for", () => {
  it("takes a DM, which has no mention, as the sender's own", () => {
    expect(readAddressing("what's on my plate today?", BOT)).toEqual({ to: "own", text: "what's on my plate today?" });
  });
  it("takes the bot's mention out of the text", () => {
    expect(readAddressing(`<@${BOT}> code: run the tests`, BOT)).toEqual({ to: "own", text: "code: run the tests" });
    expect(readAddressing(`hey <@${BOT}|sylo> look`, BOT)).toEqual({ to: "own", text: "hey  look" });
  });
  it("reads the bot's mention followed straight by another person's as asking that person's Sylo, with or without ask", () => {
    expect(readAddressing(`<@${BOT}> <@U0HAMED01> what are you working on`, BOT)).toEqual({ to: "other", mentioned: "U0HAMED01" });
    expect(readAddressing(`<@${BOT}> ask <@U0HAMED01|hamed> why`, BOT)).toEqual({ to: "other", mentioned: "U0HAMED01" });
  });
  it("keeps a mention anywhere else as ordinary text for the sender's own Sylo", () => {
    expect(readAddressing(`<@${BOT}> summarise what <@U0HAMED01> said`, BOT)).toEqual({ to: "own", text: "summarise what <@U0HAMED01> said" });
    expect(readAddressing(`<@U0HAMED01> <@${BOT}> hi`, BOT)).toEqual({ to: "own", text: "<@U0HAMED01>  hi" });
    expect(readAddressing(`<@${BOT}> say ask <@U0HAMED01>`, BOT)).toEqual({ to: "own", text: "say ask <@U0HAMED01>" });
  });
  it("does not take another user whose id only begins like the bot's, and does not treat the bot mentioning itself as another person", () => {
    expect(readAddressing(`<@${BOT}X> hi`, BOT)).toEqual({ to: "own", text: `<@${BOT}X> hi` });
    expect(readAddressing(`<@${BOT}> <@${BOT}> hi`, BOT)).toEqual({ to: "own", text: `<@${BOT}> hi` });
  });
  it("keeps the line breaks of the text", () => {
    expect(readAddressing(`<@${BOT}> run:\n\`\`\`\nls\n\`\`\``, BOT)).toEqual({ to: "own", text: "run:\n```\nls\n```" });
  });
});

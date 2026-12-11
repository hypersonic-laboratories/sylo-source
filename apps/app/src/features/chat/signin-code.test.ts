// The composer's seam for a code typed while a sign-in waits for one (./signin-code.ts): taken only when the core takes it, and never a message
// once it was that code.
import { describe, expect, it, vi } from "vitest";
import { routeCode } from "./signin-code";

const sent = { answerWithCode: vi.fn(() => ({ site: "quollgame.example", sent: true })) };
const refused = { answerWithCode: vi.fn(() => ({ site: "quollgame.example", sent: false })) };
const none = { answerWithCode: vi.fn(() => undefined) };
const typed = { typed: "482913", raw: undefined, staged: false, live: true } as const;

describe("a code typed in the composer", () => {
  it("is taken when the sign-in core takes it, and said to a screen reader with the site", () => {
    const say = vi.fn();
    expect(routeCode({ ...typed, signins: sent }, say)).toBe("sent");
    expect(sent.answerWithCode).toHaveBeenCalledWith("482913");
    expect(say).toHaveBeenCalledWith("Code sent to quollgame.example");
  });

  it("is a message when the core leaves it, or when there is no sign-in core", () => {
    const say = vi.fn();
    expect(routeCode({ ...typed, signins: none }, say)).toBe("message");
    expect(routeCode({ ...typed, signins: undefined }, say)).toBe("message");
    expect(say).not.toHaveBeenCalled();
  });

  it("is refused, and never a message, when it was the code and the sign-in could not take it", () => {
    const say = vi.fn();
    expect(routeCode({ ...typed, signins: refused }, say)).toBe("refused");
    expect(say).toHaveBeenCalledWith("That code did not go to quollgame.example. The sign-in card says why.");
  });

  it("is tried only for the composer's own words, with nothing staged, on a live chat", () => {
    const say = vi.fn();
    const core = { answerWithCode: vi.fn(() => ({ site: "quollgame.example", sent: true })) };
    expect(routeCode({ ...typed, raw: "482913", signins: core }, say)).toBe("message");
    expect(routeCode({ ...typed, staged: true, signins: core }, say)).toBe("message");
    expect(routeCode({ ...typed, live: false, signins: core }, say)).toBe("message");
    expect(core.answerWithCode).not.toHaveBeenCalled();
  });
});

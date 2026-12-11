import { describe, expect, it } from "vitest";
import { LateAccess, phoneBackText } from "./late.ts";

describe("what a command that was told the phone is needed comes back to", () => {
  it("tells nothing when no command waited, and one outcome naming each namespace once the phone answers", async () => {
    const late = new LateAccess(() => 5);
    expect(late.opened()).toBe(false);
    expect(await late.outcomes.pending()).toEqual([]);
    late.waited("calendar");
    late.waited("calendar");
    late.waited("app");
    expect(late.waiting).toBe(true);
    expect(late.opened()).toBe(true);
    expect(late.waiting).toBe(false);
    expect(await late.outcomes.pending()).toEqual([{ id: 1, text: phoneBackText(["calendar", "app"]), at: 5 }]);
  });

  it("drops a namespace a command opened itself after, and everything once the person said no", async () => {
    const late = new LateAccess(() => 5);
    late.waited("calendar");
    late.waited("app");
    late.opened();
    late.served("calendar");
    const [left] = await late.outcomes.pending();
    expect(left?.text).toContain("sylo app");
    expect(left?.text).not.toContain("sylo calendar");
    late.served("app");
    expect(await late.outcomes.pending()).toEqual([]);
    late.waited("mail");
    late.drop();
    expect(late.opened()).toBe(false);
  });

  it("is told once: a turn taking the outcome ends it", async () => {
    const late = new LateAccess(() => 5);
    late.waited("mail");
    late.opened();
    const [told] = await late.outcomes.pending();
    await late.outcomes.consume([told?.id ?? 0]);
    expect(await late.outcomes.pending()).toEqual([]);
  });

  it("words the outcome without the words the copy lint refuses", () => {
    const text = phoneBackText(["mail"]);
    expect(text).not.toMatch(/\b(agent|assistant|bot)\b/iu);
    expect(text).not.toContain("—");
  });
});

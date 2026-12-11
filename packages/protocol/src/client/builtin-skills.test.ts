// The built-in skills on the wire (client protocol rule 1096, capability `builtin_skills`).
import { describe, expect, it } from "vitest";
import { builtinSkillItemSchema, builtinSkillSetFrameSchema, builtinSkillsFrameSchema } from "./builtin-skills.ts";
import { CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 12, 12, 0, 0);
const item = {
  id: "weekly-review",
  title: "Weekly review",
  subtitle: "A short look back at your week",
  asks: ["Review my week"],
  needs: ["mail", "app:notes"],
};

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function opened(caps: string[]): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as ServerFrame[]) {
    chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(caps) }));
  }
  return chat;
}

describe("builtin_skills", () => {
  it("accepts a list with flags, an empty list, and a refusal", () => {
    expect(builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on: true, items: [{ ...item, off: true, replaced: true }] }).success).toBe(true);
    expect(builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on: false, items: [] }).success).toBe(true);
    expect(builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on: true, items: [item], refused: true }).success).toBe(true);
  });

  it("refuses what the schema does not take", () => {
    const frame = (items: unknown[], on = true) => builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on, items }).success;
    expect(frame([item, item])).toBe(false);
    expect(frame([item], false)).toBe(false);
    expect(frame(Array.from({ length: 65 }, (_, index) => ({ ...item, id: `skill-${index}` })))).toBe(false);
    expect(builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on: true, items: [], extra: 1 }).success).toBe(false);
    expect(builtinSkillsFrameSchema.safeParse({ type: "builtin_skills", on: true, items: [], refused: false }).success).toBe(false);
  });

  it("holds each item to its limits", () => {
    const ok = (change: Record<string, unknown>) => builtinSkillItemSchema.safeParse({ ...item, ...change }).success;
    expect(ok({})).toBe(true);
    expect(ok({ id: "a".repeat(23) })).toBe(false);
    expect(ok({ id: "Bad_Id" })).toBe(false);
    expect(ok({ title: "t".repeat(41) })).toBe(false);
    expect(ok({ subtitle: "s".repeat(81) })).toBe(false);
    expect(ok({ subtitle: "" })).toBe(false);
    expect(ok({ asks: [] })).toBe(false);
    expect(ok({ asks: Array.from({ length: 7 }, () => "ask") })).toBe(false);
    expect(ok({ asks: ["a".repeat(121)] })).toBe(false);
    expect(ok({ needs: ["browser", "mail", "calendar", "remote", "app:x"] })).toBe(false);
    expect(ok({ needs: ["files"] })).toBe(false);
    expect(ok({ off: false })).toBe(false);
    expect(ok({ extra: 1 })).toBe(false);
  });

  it("takes builtin_skill_set with a boolean and a grammar id only", () => {
    expect(builtinSkillSetFrameSchema.safeParse({ type: "builtin_skill_set", id: "weekly-review", on: false }).success).toBe(true);
    expect(builtinSkillSetFrameSchema.safeParse({ type: "builtin_skill_set", id: "weekly-review", on: "no" }).success).toBe(false);
    expect(builtinSkillSetFrameSchema.safeParse({ type: "builtin_skill_set", id: "Weekly", on: true }).success).toBe(false);
    expect(builtinSkillSetFrameSchema.safeParse({ type: "builtin_skill_set", id: "weekly-review" }).success).toBe(false);
  });

  it("is sent and heard only where the welcome named builtin_skills", () => {
    const speaking = opened(["builtin_skills"]);
    expect(sent(speaking.builtinSkillSet("weekly-review", false))).toEqual([{ type: "builtin_skill_set", id: "weekly-review", on: false }]);
    expect(sent(opened(["pod_bundles"]).builtinSkillSet("weekly-review", false))).toEqual([]);
    const told: ServerFrame = { type: "builtin_skills", on: true, items: [item] };
    expect(speaking.received(encodeServerFrame(told, { minor: CAPS_MINOR, caps: new Set(["builtin_skills"]) })).events).toContainEqual({
      kind: "builtin_skills",
      builtinSkills: told,
    });
    expect(speaking.builtinSkillsHeard).toEqual(told);
    expect(() => encodeServerFrame(told, { minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) })).toThrow();
  });

  it("is refused from a connection without the capability (unknown_frame) and from a companion without pod_apps_any_client (device_required)", () => {
    const wire = JSON.stringify({ v: 1, type: "builtin_skill_set", id: "weekly-review", on: false });
    const client = { role: "client", minor: CAPS_MINOR, caps: new Set(["pod_bundles"]) } as const;
    expect(receiveClientFrame("open", wire, client)).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", wire, { ...client, caps: new Set(["builtin_skills"]) })).toMatchObject({
      ok: true,
      frame: { type: "builtin_skill_set" },
    });
    const companion = { role: "companion", minor: CAPS_MINOR } as const;
    expect(receiveClientFrame("open", wire, { ...companion, caps: new Set(["builtin_skills"]) })).toMatchObject({ ok: false, code: "device_required" });
    expect(receiveClientFrame("open", wire, { ...companion, caps: new Set(["builtin_skills", "pod_apps_any_client"]) })).toMatchObject({ ok: true });
  });
});

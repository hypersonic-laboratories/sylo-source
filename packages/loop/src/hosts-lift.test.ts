// The lift and held members a host's frames still carry (the client protocol's host frames; the device-host spec, rule 26.13): an older host that
// still holds sends `held` and `lifted`, and a peer still sends `lift` and `readOutside`, so each decodes. Your Sylo sends none of them.
import { decodeHostFrame, decodeToHostFrame, encodeHostFrame, encodeToHostFrame } from "@sylo/protocol/client/codec";
import {
  frameMinor,
  HOST_LIFT_MINOR,
  HOST_READ_MINOR,
  type HostCallFrame,
  type HostResultFrame,
  MAX_HELD_FIELDS,
  MAX_HELD_VALUE,
} from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

const DIGEST = "A".repeat(43);
const TARGET: NonNullable<HostResultFrame["held"]> = {
  app: "Messages",
  window: "Sam",
  element: "Send",
  fields: [{ role: "TextField", label: "Message", value: "see you at 8" }],
  digest: DIGEST,
};

describe("the members of a lift, on the wire", () => {
  const base: HostCallFrame = {
    type: "host_call",
    callId: "c1",
    op: "key",
    args: { app: "Messages", keys: "return" },
    budgetMs: 20_000,
    origin: "turn",
    work: "turn-1",
    readOutside: true,
    lift: [{ id: "h1", digest: DIGEST }],
  };

  it("are members only a host connection of HOST_LIFT_MINOR may be sent, one to four, only for the person's own turn", () => {
    expect(frameMinor(base)).toBe(HOST_LIFT_MINOR);
    const { lift: _lift, ...plain } = base;
    expect(frameMinor(plain)).toBe(HOST_READ_MINOR);
    expect(decodeToHostFrame(encodeToHostFrame(base))).toEqual({ ok: true, frame: base });
    const wire = JSON.parse(encodeToHostFrame(base)) as Record<string, unknown>;
    for (const bad of [[], [{ id: "h1" }], [{ id: "h1", digest: "short" }], Array.from({ length: 5 }, (_, n) => ({ id: `h${n}`, digest: DIGEST }))]) {
      expect(decodeToHostFrame(JSON.stringify({ ...wire, lift: bad })).ok).toBe(false);
    }
    expect(decodeToHostFrame(JSON.stringify({ ...wire, origin: "task" })).ok).toBe(false);
  });
});

describe("a result's record and lift, on the wire", () => {
  const held: HostResultFrame = { type: "host_result", callId: "c1", outcome: "refused", code: "held", held: TARGET };

  it("carries what a held call would have acted on only with the code held, and the lift a call used only with done or failed", () => {
    expect(frameMinor(held)).toBe(HOST_LIFT_MINOR);
    expect(decodeHostFrame(encodeHostFrame(held))).toEqual({ ok: true, frame: held });
    const wire = JSON.parse(encodeHostFrame(held)) as Record<string, unknown>;
    expect(decodeHostFrame(JSON.stringify({ ...wire, code: "declined" })).ok).toBe(false);
    expect(decodeHostFrame(JSON.stringify({ ...wire, held: { ...TARGET, digest: "short" } })).ok).toBe(false);
    expect(decodeHostFrame(JSON.stringify({ ...wire, held: { ...TARGET, window: "two\nlines" } })).ok).toBe(false);
    expect(decodeHostFrame(JSON.stringify({ ...wire, held: { ...TARGET, extra: 1 } })).ok).toBe(false);
    // The record's text is the window's fields, each whole: a value may be empty, and none may be cut short or run over lines.
    const withFields = (fields: unknown) => decodeHostFrame(JSON.stringify({ ...wire, held: { ...TARGET, fields } })).ok;
    const field = { role: "TextField", label: "To", value: "ana@example.com" };
    expect(withFields([field, { role: "TextArea", value: "" }, { ...field, value: "v".repeat(MAX_HELD_VALUE) }])).toBe(true);
    expect(withFields(Array.from({ length: MAX_HELD_FIELDS }, () => field))).toBe(true);
    expect(withFields(Array.from({ length: MAX_HELD_FIELDS + 1 }, () => field))).toBe(false);
    expect(withFields([{ ...field, value: "v".repeat(MAX_HELD_VALUE + 1) }])).toBe(false);
    expect(withFields([{ ...field, value: "two\nlines" }])).toBe(false);
    for (const hidden of ["\u2028", "\u2029", "\u200B", "\u2063", "\u202E"]) {
      expect(withFields([{ ...field, value: `a${hidden}b` }]), `value ${hidden.codePointAt(0)}`).toBe(false);
      expect(withFields([{ ...field, label: `a${hidden}b` }]), `label ${hidden.codePointAt(0)}`).toBe(false);
      expect(withFields([{ ...field, role: `a${hidden}b` }]), `role ${hidden.codePointAt(0)}`).toBe(false);
    }
    expect(withFields([{ ...field, value: ["a", "b", "c"].join("\u200D") }]), "the joiners a script needs stay").toBe(true);
    expect(withFields([{ ...field, label: "" }])).toBe(false);
    expect(withFields([{ ...field, role: "" }])).toBe(false);
    expect(withFields([{ ...field, text: "no" }])).toBe(false);
    expect(withFields([])).toBe(false);
    expect(decodeHostFrame(JSON.stringify({ ...wire, held: { ...TARGET, text: "the last 400 characters" } })).ok).toBe(false);
    const done: HostResultFrame = { type: "host_result", callId: "c1", outcome: "done", text: "Pressed.", grant: "policy", lifted: "h1" };
    expect(frameMinor(done)).toBe(HOST_LIFT_MINOR);
    expect(decodeHostFrame(encodeHostFrame(done))).toEqual({ ok: true, frame: done });
    expect(decodeHostFrame(JSON.stringify({ ...JSON.parse(encodeHostFrame(done)), outcome: "refused", code: "held", text: undefined })).ok).toBe(false);
  });
});

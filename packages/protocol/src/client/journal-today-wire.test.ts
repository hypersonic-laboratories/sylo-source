// Today's conversations on the wire (client protocol, capability `journal_today`; change `journal_today`): a line may be `over`, and a connection that did not say
// the capability is never sent one, so an older app cannot draw a finished conversation as going.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, rereadOwn } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { liveLineSchema } from "./journal-items.ts";

const AT = Date.UTC(2026, 10, 9, 12, 0, 0);
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["journal_today"]) };
const SILENT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };

const going = { group: "chat", line: "Plan the trip", since: AT } as const;
const over = { group: "chat", line: "Dinner ideas", since: AT - 60_000, over: true } as const;
const page = (live: readonly (typeof going | typeof over)[]): ServerFrame => ({
  type: "journal_items",
  opId: "op-1",
  day: "2026-11-09",
  items: [],
  more: false,
  live: [...live],
});
const liveOf = (wire: string): unknown => (JSON.parse(wire) as { live?: unknown }).live;

describe("journal_today", () => {
  it("is a named capability this build says in its hello", () => {
    expect(CAPS.journal_today).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("journal_today");
  });

  it("allows over only as true", () => {
    expect(liveLineSchema.safeParse(over).success).toBe(true);
    expect(liveLineSchema.safeParse({ ...over, over: false }).success).toBe(false);
    expect(liveLineSchema.safeParse(going).success).toBe(true);
  });

  it("sends a connection that said it the over lines, kept whole", () => {
    const frame = page([going, over]);
    const wire = encodeServerFrame(frame, SPEAKS);
    expect(liveOf(wire)).toEqual([going, over]);
    expect(decodeServerFrame(wire)).toEqual({ ok: true, frame });
    expect(rereadOwn(frame)).toEqual({ ok: true, frame });
  });

  it("sends a connection that did not say it no over line, and no live member when none is left", () => {
    expect(liveOf(encodeServerFrame(page([going, over]), SILENT))).toEqual([going]);
    expect(encodeServerFrame(page([over]), SILENT)).not.toContain('"live"');
    expect(encodeServerFrame(page([over, { ...over, since: AT - 120_000 }]), SILENT)).not.toContain("over");
    // what an older client can decode: no member it does not know
    expect(decodeServerFrame(encodeServerFrame(page([going, over]), SILENT)).ok).toBe(true);
  });

  it("leaves a page with no over line, and every other frame, as it was", () => {
    expect(liveOf(encodeServerFrame(page([going]), SILENT))).toEqual([going]);
    const plain: ServerFrame = { type: "journal_items", opId: "op-1", day: "2026-11-09", items: [], more: false };
    expect(encodeServerFrame(plain, SILENT)).toBe(encodeServerFrame(plain, SPEAKS));
  });
});

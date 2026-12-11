// The week's Sparks by category (client protocol, rules 931 to 934), past what the vectors say: who may send and be sent the member (that a session asks for it
// only where it is told is pinned in apps/app/src/core/chat/store.test.ts).
import { describe, expect, it } from "vitest";
import { SPARKS_APPS_MINOR } from "./apps.ts";
import { decodeServerFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { PROTOCOL_MAJOR, PROTOCOL_MINOR, SPARKS_BREAKDOWN_MINOR, SPARKS_MINOR, type SparksFrame, sparksCategories, sparksRows } from "./frames.ts";

const WEEK: SparksFrame = {
  type: "sparks",
  requestId: "sparks-1",
  plan: "free",
  used: 300,
  limit: 250_000_000,
  renews: 1_791_892_800_000,
  breakdown: [
    { category: "chat", sparks: 200 },
    { category: "browser", sparks: 100 },
  ],
};

describe("the week's Sparks by category", () => {
  it("is the newest minor, above the one that added Sparks", () => {
    expect(SPARKS_BREAKDOWN_MINOR).toBeGreaterThan(SPARKS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SPARKS_BREAKDOWN_MINOR);
  });

  it("names a fixed set of thirteen categories, none of them a word for your Sylo", () => {
    expect(sparksCategories).toHaveLength(13);
    expect(sparksCategories.join(" ")).not.toMatch(/agent|assistant|bot/u);
  });

  it("is told only to a connection of the minor that added it", () => {
    expect(JSON.parse(encodeServerFrame(WEEK, SPARKS_BREAKDOWN_MINOR)).breakdown).toEqual(WEEK.breakdown);
    const older = JSON.parse(encodeServerFrame(WEEK, SPARKS_BREAKDOWN_MINOR - 1)) as Record<string, unknown>;
    expect("breakdown" in older).toBe(false);
    expect(older).toMatchObject({ type: "sparks", used: 300, limit: 250_000_000 });
    // A week with no breakdown is the same to every connection.
    const { breakdown: _, ...plain } = WEEK;
    expect(JSON.parse(encodeServerFrame(plain, SPARKS_MINOR))).toEqual({ v: PROTOCOL_MAJOR, ...plain });
  });

  it("is asked for only by a connection of the minor that added it", () => {
    const ask = JSON.stringify({ v: PROTOCOL_MAJOR, type: "sparks_get", requestId: "sparks-1", breakdown: true });
    expect(receiveClientFrame("open", ask, { role: "client", minor: SPARKS_BREAKDOWN_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", ask, { role: "client", minor: SPARKS_BREAKDOWN_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    const plain = JSON.stringify({ v: PROTOCOL_MAJOR, type: "sparks_get", requestId: "sparks-1" });
    expect(receiveClientFrame("open", plain, { role: "client", minor: SPARKS_MINOR })).toMatchObject({ ok: true });
  });

  it("is refused by a client when it does not add up, repeats a category or comes out of order", () => {
    const wire = (breakdown: unknown, used = 300) => JSON.stringify({ v: PROTOCOL_MAJOR, ...WEEK, used, breakdown });
    const read = (text: string) => decodeServerFrame(text);
    expect(read(wire(WEEK.breakdown))).toMatchObject({ ok: true });
    expect(read(wire(WEEK.breakdown, 301))).toMatchObject({ ok: false });
    expect(
      read(
        wire([
          { category: "chat", sparks: 150 },
          { category: "chat", sparks: 150 },
        ]),
      ),
    ).toMatchObject({ ok: false });
    expect(
      read(
        wire([
          { category: "browser", sparks: 100 },
          { category: "chat", sparks: 200 },
        ]),
      ),
    ).toMatchObject({ ok: false });
    expect(read(wire([{ category: "agent", sparks: 300 }]))).toMatchObject({ ok: false });
  });
});

// The Hub apps in the week (rule 933, from SPARKS_APPS_MINOR): an `apps` row beside the categories, told app by app in `byApp`.
const WITH_APPS: SparksFrame = {
  type: "sparks",
  requestId: "sparks-1",
  plan: "free",
  used: 600,
  limit: 250_000_000,
  renews: 1_791_892_800_000,
  breakdown: [
    { category: "chat", sparks: 300 },
    { category: "apps", sparks: 200 },
    { category: "other", sparks: 100 },
  ],
  byApp: [
    { app: "meeting-notes", sparks: 150 },
    { app: "receipt-box", sparks: 50 },
  ],
};

describe("the Hub apps in the week's Sparks", () => {
  it("is a row of its own and never a category a booking is made under, nor the connected accounts", () => {
    expect(sparksRows).toEqual([...sparksCategories, "apps"]);
    expect(sparksCategories).not.toContain("apps");
    expect(sparksRows).toContain("connectors");
  });

  it("is told, with the apps it is made of, to a connection of the minor that added it", () => {
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SPARKS_APPS_MINOR);
    const wire = JSON.parse(encodeServerFrame(WITH_APPS, SPARKS_APPS_MINOR));
    expect(wire.breakdown).toEqual(WITH_APPS.breakdown);
    expect(wire.byApp).toEqual(WITH_APPS.byApp);
    expect(decodeServerFrame(JSON.stringify(wire))).toMatchObject({ ok: true });
  });

  it("is told as other to an older connection, folded into its other row, in order, with no apps and the same total", () => {
    const older = JSON.parse(encodeServerFrame(WITH_APPS, SPARKS_APPS_MINOR - 1)) as { breakdown: { category: string; sparks: number }[]; used: number };
    expect("byApp" in older).toBe(false);
    expect(older.breakdown).toEqual([
      { category: "chat", sparks: 300 },
      { category: "other", sparks: 300 },
    ]);
    expect(older.breakdown.reduce((sum, row) => sum + row.sparks, 0)).toBe(older.used);
    // Without an other row of its own the apps are the other row; and re-sorted, largest first.
    const alone: SparksFrame = {
      ...WITH_APPS,
      used: 500,
      breakdown: [
        { category: "apps", sparks: 400 },
        { category: "chat", sparks: 100 },
      ],
      byApp: [{ app: "meeting-notes", sparks: 400 }],
    };
    const folded = JSON.parse(encodeServerFrame(alone, SPARKS_APPS_MINOR - 1)) as { breakdown: { category: string; sparks: number }[] };
    expect(folded.breakdown).toEqual([
      { category: "other", sparks: 400 },
      { category: "chat", sparks: 100 },
    ]);
    // A connection that reads no breakdown at all still reads none.
    const oldest = JSON.parse(encodeServerFrame(WITH_APPS, SPARKS_BREAKDOWN_MINOR - 1)) as Record<string, unknown>;
    expect("breakdown" in oldest || "byApp" in oldest).toBe(false);
  });

  it("is refused by a client when the apps do not add up to the row, there is one without the other, an app repeats or they are out of order", () => {
    const wire = (over: Record<string, unknown>) => decodeServerFrame(JSON.stringify({ v: PROTOCOL_MAJOR, ...WITH_APPS, ...over }));
    expect(wire({})).toMatchObject({ ok: true });
    expect(wire({ byApp: [{ app: "meeting-notes", sparks: 150 }] })).toMatchObject({ ok: false });
    expect(wire({ byApp: undefined })).toMatchObject({ ok: false });
    expect(wire({ breakdown: [{ category: "chat", sparks: 300 }], used: 300, byApp: [{ app: "meeting-notes", sparks: 100 }] })).toMatchObject({ ok: false });
    expect(
      wire({
        byApp: [
          { app: "meeting-notes", sparks: 100 },
          { app: "meeting-notes", sparks: 100 },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(
      wire({
        byApp: [
          { app: "receipt-box", sparks: 50 },
          { app: "meeting-notes", sparks: 150 },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(wire({ byApp: [{ app: "Not An Id", sparks: 200 }] })).toMatchObject({ ok: false });
  });
});

describe("the songs row (rule 931, capability sparks_music)", () => {
  const Songs: SparksFrame = {
    type: "sparks",
    requestId: "sparks-2",
    plan: "free",
    used: 350,
    limit: 250_000_000,
    renews: 1_791_892_800_000,
    breakdown: [
      { category: "music", sparks: 200 },
      { category: "chat", sparks: 100 },
      { category: "other", sparks: 50 },
    ],
  };

  it("is told as music to a connection that speaks it", () => {
    const wire = JSON.parse(encodeServerFrame(Songs, { minor: PROTOCOL_MINOR, caps: new Set(["sparks_music"]) })) as { breakdown: unknown };
    expect(wire.breakdown).toEqual(Songs.breakdown);
    expect(decodeServerFrame(JSON.stringify(wire))).toMatchObject({ ok: true });
  });

  it("is folded into other, in order and with the same total, for a connection that does not", () => {
    const wire = JSON.parse(encodeServerFrame(Songs, { minor: PROTOCOL_MINOR, caps: new Set() })) as {
      breakdown: { category: string; sparks: number }[];
      used: number;
    };
    expect(wire.breakdown).toEqual([
      { category: "other", sparks: 250 },
      { category: "chat", sparks: 100 },
    ]);
    expect(wire.breakdown.reduce((sum, row) => sum + row.sparks, 0)).toBe(wire.used);
    expect(decodeServerFrame(JSON.stringify(wire))).toMatchObject({ ok: true });
  });
});

import { describe, expect, test } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { MAX_ADD_TRACKS, MUSIC_CLIENT_TYPES, MUSIC_SERVER_TYPES, musicFieldsSchema, musicLimits, trackRecordSchema } from "./music.ts";

const FILE = `f${"A".repeat(21)}`;
const ASK = "a".repeat(22);
const withMusic = { minor: CAPS_MINOR, caps: new Set(["music"]) };
const without = { minor: CAPS_MINOR, caps: new Set<string>() };
const wire = (frame: Record<string, unknown>): string => JSON.stringify({ v: 1, ...frame });

const TRACK = { id: FILE, file: FILE, title: "Blue", source: "upload", favourite: false, addedAt: 1, plays: 0, size: 100, media: "audio/mpeg" } as const;
const CLIENT: Record<(typeof MUSIC_CLIENT_TYPES)[number], Record<string, unknown>> = {
  music_list: { type: "music_list", requestId: "r1", query: "blue" },
  music_add: { type: "music_add", opId: "o1", files: [FILE] },
  music_edit: { type: "music_edit", opId: "o1", track: FILE, fields: { favourite: true } },
  music_remove: { type: "music_remove", opId: "o1", tracks: [FILE], delete: false },
  playlist_put: { type: "playlist_put", opId: "o1", name: "Drive", tracks: [FILE] },
  playlist_delete: { type: "playlist_delete", opId: "o1", id: `p${"A".repeat(21)}` },
  music_make: { type: "music_make", ask: ASK, prompt: "a calm song", length: 150, takes: 2 },
  music_make_cancel: { type: "music_make_cancel", ask: ASK },
  music_keep_take: { type: "music_keep_take", opId: "o1", job: "j1", take: 1 },
  music_played: { type: "music_played", tracks: [FILE, FILE] },
};
const SERVER: Record<(typeof MUSIC_SERVER_TYPES)[number], ServerFrame> = {
  music_page: { type: "music_page", requestId: "r1", tracks: [TRACK], version: 3 },
  music_track: { type: "music_track", track: TRACK },
  music_gone: { type: "music_gone", tracks: [FILE] },
  playlist: { type: "playlist", playlist: { id: `p${"A".repeat(21)}`, name: "Drive", tracks: [FILE], at: 1 } },
  playlist_gone: { type: "playlist_gone", id: `p${"A".repeat(21)}` },
  music_job: { type: "music_job", id: "j1", ask: ASK, state: "making", startedAt: 1, lengthMs: 150_000, takes: [{ take: 1, state: "making" }] },
  music_result: { type: "music_result", ref: "o1", outcome: "refused", code: "limit_reached" },
};

describe("the music frames (capability music)", () => {
  test("every client frame is taken from a connection that said music and refused as unknown from one that did not", () => {
    for (const type of MUSIC_CLIENT_TYPES) {
      expect(receiveClientFrame("open", wire(CLIENT[type]), { role: "client", ...withMusic }), type).toMatchObject({ ok: true });
      expect(receiveClientFrame("open", wire(CLIENT[type]), { role: "client", ...without }), type).toMatchObject({ ok: false, code: "unknown_frame" });
    }
  });

  test("every server frame is lowered away from a connection that did not say music, and round-trips for one that did", () => {
    for (const type of MUSIC_SERVER_TYPES) {
      const frame = SERVER[type];
      expect(() => encodeServerFrame(frame, without), type).toThrow(FrameError);
      expect(decodeServerFrame(encodeServerFrame(frame, withMusic)), type).toMatchObject({ ok: true, frame });
    }
  });

  test("a frame member outside the schema, a repeated id and too many ids are refused", () => {
    const refused = (frame: Record<string, unknown>): boolean => !receiveClientFrame("open", wire(frame), { role: "client", ...withMusic }).ok;
    expect(refused({ ...CLIENT.music_add, extra: 1 })).toBe(true);
    expect(refused({ ...CLIENT.music_add, files: [FILE, FILE] })).toBe(true);
    expect(refused({ ...CLIENT.music_add, files: Array.from({ length: MAX_ADD_TRACKS + 1 }, (_, i) => `f${String(i).padStart(21, "0")}`) })).toBe(true);
    expect(refused({ ...CLIENT.music_played, tracks: Array.from({ length: 51 }, () => FILE) })).toBe(true);
    expect(refused({ ...CLIENT.music_make, length: 29 })).toBe(true);
    expect(refused({ ...CLIENT.music_make, takes: 3 })).toBe(true);
    expect(refused({ ...CLIENT.music_make, ask: "short" })).toBe(true);
    expect(refused({ ...CLIENT.music_edit, fields: {} })).toBe(true);
  });

  test("a record is strict, and an edit's fields hold only what a device may correct", () => {
    expect(trackRecordSchema.safeParse({ v: 1, file: FILE, title: "Blue", source: "made", favourite: false, addedAt: 1, plays: 0 }).success).toBe(true);
    expect(trackRecordSchema.safeParse({ v: 1, file: FILE, title: "Blue", source: "made", favourite: false, addedAt: 1, plays: 0, size: 1 }).success).toBe(
      false,
    );
    expect(musicFieldsSchema.safeParse({ plays: 5 }).success).toBe(false);
    expect(musicFieldsSchema.safeParse({ artist: null, favourite: true }).success).toBe(true);
  });
});

describe("which limit refused (capability music_limit)", () => {
  const refused = { type: "music_result", ref: "o1", outcome: "refused", code: "limit_reached", limit: "sparks_week" } as const;
  const job = {
    type: "music_job",
    id: "j".repeat(22),
    state: "failed",
    startedAt: 1,
    lengthMs: 1000,
    takes: [{ take: 1, state: "failed", code: "limit_reached", limit: "account_day" }],
  } as const;
  const speaking = { minor: CAPS_MINOR, caps: new Set(["music", "music_limit"]) };

  test("is sent to a connection that said it, with the result and with a failed take", () => {
    expect(JSON.parse(encodeServerFrame(refused as unknown as ServerFrame, speaking))).toMatchObject({ limit: "sparks_week" });
    expect(JSON.parse(encodeServerFrame(job as unknown as ServerFrame, speaking)).takes[0]).toMatchObject({ limit: "account_day" });
    for (const limit of musicLimits) {
      expect(decodeServerFrame(encodeServerFrame({ ...refused, limit } as unknown as ServerFrame, speaking)).ok, limit).toBe(true);
    }
  });

  test("is left out for a connection that did not, and what is left still reads on the old schema", () => {
    const old = JSON.parse(encodeServerFrame(refused as unknown as ServerFrame, withMusic));
    expect(old).not.toHaveProperty("limit");
    expect(old).toMatchObject({ code: "limit_reached", outcome: "refused" });
    expect(JSON.parse(encodeServerFrame(job as unknown as ServerFrame, withMusic)).takes[0]).not.toHaveProperty("limit");
    expect(decodeServerFrame(encodeServerFrame(refused as unknown as ServerFrame, withMusic)).ok).toBe(true);
  });
});

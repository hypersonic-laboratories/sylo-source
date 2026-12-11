// Capability `drive_locked`: the password's frames go only to and from a connection that said it, and the password and the hash made from it are never a member of one.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { lockPwKeepFrameSchema, lockPwOpenFrameSchema, lockPwResultFrameSchema, lockPwSetFrameSchema } from "./drive-locked-pw.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const REQUEST = "A".repeat(160);
const STATEMENT = "AAAA";
const frames = [
  { type: "lock_pw_open", requestId: "r-1", generation: 1, request: REQUEST },
  { type: "lock_pw_state", requestId: "r-2" },
  { type: "lock_pw_set", requestId: "r-3", generation: 1, statement: STATEMENT, request: REQUEST },
  { type: "lock_pw_keep", opId: "k-1", generation: 1, salt: "A".repeat(22), wrap: "A".repeat(86) },
  { type: "lock_pw_remove", opId: "x-1", generation: 1, statement: STATEMENT },
] as const;

describe("the Locked password under drive_locked", () => {
  it("is no capability of its own", () => {
    expect(CAPS).not.toHaveProperty("drive_locked_pw");
    expect(CAPS.drive_locked).not.toHaveProperty("minor");
  });

  it("its frames are unknown_frame without the capability", () => {
    for (const frame of frames) {
      const wire = JSON.stringify({ v: 1, ...frame });
      expect(receiveClientFrame("open", wire, open([]))).toMatchObject({ ok: false, code: "unknown_frame" });
      expect(receiveClientFrame("open", wire, open(["drive_locked"]))).toMatchObject({ ok: true });
    }
  });

  it("never carries the password, its hash or the lock's secret, and keeps a request to the length a sealed one has", () => {
    for (const member of ["password", "h", "t", "ls"]) {
      expect(lockPwOpenFrameSchema.safeParse({ ...frames[0], [member]: "A".repeat(43) }).success).toBe(false);
      expect(lockPwSetFrameSchema.safeParse({ ...frames[2], [member]: "A".repeat(43) }).success).toBe(false);
    }
    expect(lockPwOpenFrameSchema.safeParse({ ...frames[0], request: "A".repeat(159) }).success).toBe(false);
    expect(lockPwOpenFrameSchema.safeParse({ ...frames[0], request: "A".repeat(161) }).success).toBe(false);
    expect(lockPwKeepFrameSchema.safeParse({ ...frames[3], wrap: "A".repeat(85) }).success).toBe(false);
    expect(lockPwKeepFrameSchema.safeParse({ ...frames[3], salt: "A".repeat(23) }).success).toBe(false);
  });

  it("a result says an answer exactly for ok and set, a code exactly for a refusal and the state exactly for a state", () => {
    const base = { type: "lock_pw_result", requestId: "r" } as const;
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "ok", answer: "A".repeat(107) }).success).toBe(true);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "ok" }).success).toBe(false);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "wrong", answer: "A".repeat(107), left: 4 }).success).toBe(false);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "wrong", left: 15, seconds: 60 }).success).toBe(true);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "refused" }).success).toBe(false);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "refused", code: "unavailable" }).success).toBe(true);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "state", set: true, seq: 1, off: false }).success).toBe(true);
    expect(lockPwResultFrameSchema.safeParse({ ...base, outcome: "state", set: true }).success).toBe(false);
  });

  it("is lowered away for a connection without the capability, and reaches one with it whole", () => {
    const result: ServerFrame = { type: "lock_pw_result", requestId: "r", outcome: "off" };
    expect(() => forCaps(result, new Set())).toThrow();
    expect(forCaps(result, new Set(["drive_locked"]))).toEqual(result);
    const info = { lock: "A".repeat(22), kid: "A".repeat(22), lp: "A".repeat(43), made: "2026-11-12T00:00:00.000Z" };
    const page: ServerFrame = {
      type: "locked_page",
      requestId: "r",
      items: [],
      info: { ...info, pw: { generation: 1, salt: "A".repeat(22), wrap: "A".repeat(86) } },
    };
    expect(() => forCaps(page, new Set())).toThrow();
    expect(forCaps(page, new Set(["drive_locked"]))).toEqual(page);
    expect(CAP_LOWERINGS.map(([name]) => name)).toContain("drive_locked");
  });

  it("the key a password try is sealed to is never a member of a frame: it is the build's, so a hostile object cannot name its own and harvest the hash", () => {
    // the try is `generation` and the sealed `request`; no member can carry a recipient, and a stranger's is refused by the schema
    expect(Object.keys(lockPwOpenFrameSchema.shape).sort()).toEqual(["generation", "request", "requestId", "type"]);
    expect(Object.keys(lockPwSetFrameSchema.shape).sort()).toEqual(["generation", "request", "requestId", "statement", "type"]);
    const withKey = { type: "lock_pw_open", requestId: "r-1", generation: 1, request: REQUEST, recipient: "A".repeat(43) };
    expect(lockPwOpenFrameSchema.safeParse(withKey).success).toBe(false);
    expect(lockPwSetFrameSchema.safeParse({ ...withKey, type: "lock_pw_set", statement: STATEMENT }).success).toBe(false);
  });
});

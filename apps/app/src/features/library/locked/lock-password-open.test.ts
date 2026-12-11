// The password's way in: the password and `h` reach the wire only inside the sealed request, the Worker's refusals become the sheet's states, the lock's secret comes
// only from a right answer, and every secret the try held is wiped before it returns.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { LockPwResultFrame } from "@sylo/protocol/client/drive-locked-pw";
import { describe, expect, it } from "vitest";
import { openWithPassword, type PasswordCrypto } from "./lock-password-open";

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const pw = { generation: 1, salt: encodeBase64url(bytes(16, 1)), wrap: encodeBase64url(bytes(64, 2)) };
const ids = { account: bytes(32, 7), lock: bytes(16, 3), kid: bytes(16, 4), workerPk: bytes(32, 8), now: 1_000 };

function world(answer: Partial<LockPwResultFrame> | undefined, unwrap: "ok" | "bad" = "ok") {
  const held = { h: bytes(32, 9), reply: bytes(32, 5), t: bytes(32, 6), ls: bytes(32, 0xaa) };
  const seen: { password?: string; sealed?: Uint8Array } = {};
  const crypto: PasswordCrypto = {
    lockPasswordHash: ({ password }) => {
      seen.password = password;
      return { ok: true, h: held.h };
    },
    lockPasswordRequest: () => ({ ok: true, sealed: (seen.sealed = bytes(120, 0x11)), reply: held.reply }),
    lockPasswordAnswerOpen: () => ({ ok: true, t: held.t }),
    lockPasswordUnwrap: () => (unwrap === "ok" ? { ok: true, ls: held.ls } : { ok: false, code: "open_failed" }),
  };
  const sent: { generation: number; request: string }[] = [];
  const wire = async (generation: number, request: string) => {
    sent.push({ generation, request });
    return answer === undefined ? undefined : ({ type: "lock_pw_result", requestId: "r", outcome: "wrong", ...answer } as LockPwResultFrame);
  };
  return { crypto, wire, sent, held, seen };
}
const run = (w: ReturnType<typeof world>, password = "a thing only I would say") => openWithPassword({ crypto: w.crypto, wire: w.wire, pw, password, ...ids });

describe("openWithPassword", () => {
  it("opens with the secret from a right answer, sends only the sealed request, and wipes h, the reply key and t", async () => {
    const w = world({ outcome: "ok", answer: encodeBase64url(bytes(80, 1)) });
    const opened = await run(w);
    expect(opened).toMatchObject({ try: { kind: "ok" }, held: { ls: bytes(32, 0xaa) } });
    expect(w.sent).toEqual([{ generation: 1, request: encodeBase64url(bytes(120, 0x11)) }]);
    expect(JSON.stringify(w.sent)).not.toContain("only I would say");
    for (const secret of [w.held.h, w.held.reply, w.held.t]) expect([...secret].every((b) => b === 0)).toBe(true);
  });

  it("turns the Worker's refusals into the sheet's states and gives no secret", async () => {
    expect(await run(world({ outcome: "wrong", left: 17 }))).toEqual({ try: { kind: "wrong", left: 17 } });
    expect(await run(world({ outcome: "wait", seconds: 60 }))).toEqual({ try: { kind: "wait", seconds: 60 } });
    expect(await run(world({ outcome: "off" }))).toEqual({ try: { kind: "off" } });
    expect(await run(world({ outcome: "not_set" }))).toEqual({ try: { kind: "not_set" } });
    expect(await run(world({ outcome: "stale" }))).toEqual({ try: { kind: "failed" } });
    expect(await run(world(undefined))).toEqual({ try: { kind: "failed" } });
  });

  it("answers a guess shorter than 12 or longer than 256 as wrong here: nothing is sent, no try is spent, and no count is given", async () => {
    for (const guess of ["short", "", "é".repeat(6), "x".repeat(257)]) {
      const w = world({ outcome: "wrong", left: 19 });
      expect(await run(w, guess)).toEqual({ try: { kind: "wrong", left: 0 } });
      expect(w.sent).toHaveLength(0);
      expect(w.seen.password).toBeUndefined();
    }
  });

  it("sends a normal wrong guess to the Worker, NFC-normalized and unpadded, and shows the tries left", async () => {
    const w = world({ outcome: "wrong", left: 19 });
    expect(await run(w, "cafe\u0301 is a long password")).toEqual({ try: { kind: "wrong", left: 19 } });
    expect(w.sent).toHaveLength(1);
    expect(w.seen.password).toBe("caf\u00e9 is a long password");
    expect(w.seen.password).not.toContain("\u0000");
  });

  it("a right answer whose wrap does not open is a failure, never an open Locked, and still wipes", async () => {
    const w = world({ outcome: "ok", answer: encodeBase64url(bytes(80, 1)) }, "bad");
    expect(await run(w)).toEqual({ try: { kind: "failed" } });
    for (const secret of [w.held.h, w.held.reply, w.held.t]) expect([...secret].every((b) => b === 0)).toBe(true);
  });
});

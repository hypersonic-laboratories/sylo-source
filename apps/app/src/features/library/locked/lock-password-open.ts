/**
 * Opening Locked with the password on a device with no platform check (spec 2.3.6, steps 1 to 4): `h` from Argon2id in the core, sealed with a one-time reply key to the
 * key-release Worker's lock key and relayed by `lock_pw_open`; the Worker's answer `t` opens `pw.wrap`, which gives the lock's secret. The password and `h` never leave
 * this function except as that sealed request; the reply secret and `t` are wiped before it returns; nothing is logged or kept. The Worker's limits (5 wrong, a minute,
 * and so on) are the Worker's: this only turns its answer into the screen's words (./lock-rules.ts).
 */
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockPasswordRecord, LockPwResultFrame } from "@sylo/protocol/client/drive-locked-pw";
import type { HeldLock } from "./lock-device";
import { PASSWORD_MAX, PASSWORD_MIN, type PasswordTry } from "./lock-rules";

export type PasswordCrypto = Pick<SyloCrypto, "lockPasswordHash" | "lockPasswordRequest" | "lockPasswordAnswerOpen" | "lockPasswordUnwrap">;

/** What the try asks of the connection: one `lock_pw_open`, answered once (`undefined`: offline, refused, or no answer). */
export type PasswordWire = (generation: number, request: string) => Promise<LockPwResultFrame | undefined>;

export type PasswordOpening = { readonly try: Exclude<PasswordTry, { kind: "ok" }> } | { readonly try: { kind: "ok" }; readonly held: HeldLock };

/** The text the core hashes for a try: NFC, as set-up does. */
const asTried = (password: string): string => password.normalize("NFC");

/** A length no password can have is public, so it is answered here as wrong: nothing is sent and no try is spent, and no tries-left count is given. */
const outOfRange = (text: string): boolean => {
  const length = [...text].length;
  return length < PASSWORD_MIN || length > PASSWORD_MAX;
};

export async function openWithPassword(input: {
  crypto: PasswordCrypto;
  wire: PasswordWire;
  /** The Worker's lock key for the record's generation: public, pinned in the build. */
  workerPk: Uint8Array;
  account: Uint8Array;
  lock: Uint8Array;
  kid: Uint8Array;
  pw: LockPasswordRecord;
  password: string;
  now: number;
}): Promise<PasswordOpening> {
  const failed: PasswordOpening = { try: { kind: "failed" } };
  const { crypto, account, lock, kid } = input;
  const salt = decodeBase64url(input.pw.salt);
  const wrap = decodeBase64url(input.pw.wrap);
  if (salt === undefined || wrap === undefined) return failed;
  const text = asTried(input.password);
  if (outOfRange(text)) return { try: { kind: "wrong", left: 0 } };
  const hashed = crypto.lockPasswordHash({ password: text, salt });
  if (!hashed.ok) return failed;
  const h = hashed.h;
  let reply: Uint8Array | undefined;
  try {
    const request = crypto.lockPasswordRequest({ workerPk: input.workerPk, account, lock, kid, h, at: input.now });
    if (!request.ok) return failed;
    reply = request.reply;
    const answered = await input.wire(input.pw.generation, encodeBase64url(request.sealed));
    if (answered === undefined) return failed;
    switch (answered.outcome) {
      case "wrong":
        return { try: { kind: "wrong", left: answered.left ?? 0 } };
      case "wait":
        return { try: { kind: "wait", seconds: answered.seconds ?? 60 } };
      case "off":
        return { try: { kind: "off" } };
      case "not_set":
        return { try: { kind: "not_set" } };
      case "ok":
        break;
      default:
        return failed;
    }
    const sealed = answered.answer === undefined ? undefined : decodeBase64url(answered.answer);
    if (sealed === undefined) return failed;
    const t = crypto.lockPasswordAnswerOpen({ reply, account, lock, kid, answer: sealed });
    if (!t.ok) return failed;
    try {
      const ls = crypto.lockPasswordUnwrap({ t: t.t, h, account, lock, kid, wrap });
      return ls.ok ? { try: { kind: "ok" }, held: { lock, kid, ls: ls.ls } } : failed;
    } finally {
      t.t.fill(0);
    }
  } finally {
    h.fill(0);
    reply?.fill(0);
  }
}

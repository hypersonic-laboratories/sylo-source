// What an account's own chain bears out of its lines (./borne-out.ts), with the real crypto core: phones that lock another device out and start their line
// over (core/people/test-talk.ts), at a backend whose line is ahead of what the phone knows, behind it, another one, or not the account's.
import type { SyloCrypto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test, vi } from "vitest";
import { startLineOver } from "../people/line-over.ts";
import { lockOutInput, newPhone, type Phone, publishInput } from "../people/test-talk.ts";
import { lockOut } from "../rotation/lock-out.ts";
import { borneOut, keptBorneOut } from "./borne-out.ts";
import { noPhoneCore, phoneCore } from "./test-core.ts";

const NEW_WORDS = { way: "biometric", newWords: true } as const;

/** What the chain of `heads` bears out of `line`: which statement, and whether the lines before it are the ones given. */
function borne(core: SyloCrypto, { backend }: Phone, line: readonly Uint8Array[], heads: readonly Uint8Array[] = backend.heads) {
  const known = borneOut(core, { chain: backend.chain(heads), heads }, line);
  if (known === undefined) {
    return;
  }
  const [first, tip] = [line[0], line[known.statement?.n ?? -1]].map((each) => core.decodeObject("peer-line", each ?? new Uint8Array()));
  expect(known.account).toEqual(backend.chain().last().account);
  expect(known.line).toEqual(line.slice(0, (known.statement?.n ?? -1) + 1));
  expect([known.id, known.statement?.id]).toEqual([first?.ok === true && first.id, tip?.ok === true && tip.id]);
  return known.statement?.n;
}

describe.skipIf(noPhoneCore)("a line of the account's own", () => {
  test("is borne out up to where the chain stands, ahead of it, behind it, and before it began again", async () => {
    const [core, phone] = [await phoneCore(), await newPhone()];
    const { backend } = phone;
    expect(borne(core, phone, backend.line)).toBe(0);
    const before = [...backend.heads];
    expect(await lockOut(lockOutInput(phone), NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    const between = [...backend.heads];
    expect(await lockOut(lockOutInput(phone), NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    const old = [...backend.line];
    expect(old).toHaveLength(3);
    expect(borne(core, phone, old)).toBe(2);
    // the phone didn't hear of the newest head yet, or of either
    expect(borne(core, phone, old, between)).toBe(1);
    expect(borne(core, phone, old, before)).toBe(0);
    // the backend serves an older line, or part of one
    expect(borne(core, phone, old.slice(0, 2))).toBe(1);
    expect(borne(core, phone, old.slice(0, 1))).toBe(0);
    // the line starts over, once this phone's core is registered under its new id, and what it was is still the account's
    backend.registered.clear();
    backend.registered.set(encodeBase64url(phone.device.id), phone.device.coreVersion ?? 0);
    expect(await startLineOver({ line: publishInput(phone), talk: undefined })).toEqual({ state: "started" });
    expect(backend.line).toHaveLength(1);
    expect(borne(core, phone, backend.line)).toBe(0);
    expect(borne(core, phone, backend.line, between)).toBeUndefined();
    expect(borne(core, phone, old)).toBe(2);
    expect(await lockOut(lockOutInput(phone), NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    expect(borne(core, phone, backend.line)).toBe(1);
    expect(borne(core, phone, old)).toBe(2);
  }, 60_000);

  test("is checked once for each head the chain gets, whatever it came to", async () => {
    const [core, phone] = [await phoneCore(), await newPhone()];
    const { backend } = phone;
    const decode = vi.fn(core.decodeObject.bind(core));
    const borneNow = keptBorneOut({ openChain: (input) => core.openChain(input), decodeObject: decode });
    let own = { chain: backend.chain(), heads: [...backend.heads] };
    expect([borneNow(own, backend.line)?.statement?.n, borneNow(own, [])]).toEqual([0, undefined]);
    decode.mockClear();
    expect([borneNow(own, [...backend.line])?.statement?.n, borneNow(own, [])]).toEqual([0, undefined]);
    expect(decode).not.toHaveBeenCalled();
    expect(await lockOut(lockOutInput(phone), NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    expect(borneNow(own, backend.line)?.statement?.n).toBe(0);
    own = { chain: backend.chain(), heads: [...backend.heads] };
    expect(borneNow(own, backend.line)?.statement?.n).toBe(1);
  }, 60_000);

  test("is none of another account's, nor one that is changed, cut at its start, or empty", async () => {
    const [core, phone, other] = [await phoneCore(), await newPhone(), await newPhone()];
    expect(await lockOut(lockOutInput(phone), NEW_WORDS, "prompt")).toMatchObject({ ok: true });
    const [first = new Uint8Array(), second = new Uint8Array()] = phone.backend.line;
    const changed = second.slice();
    changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
    expect(borne(core, phone, [first, changed])).toBe(0);
    expect(borne(core, phone, [second])).toBeUndefined();
    expect(borne(core, phone, [])).toBeUndefined();
    expect(borne(core, phone, [Uint8Array.of(1, 2, 3), second])).toBeUndefined();
    expect(borne(core, phone, other.backend.line)).toBeUndefined();
    expect(borne(core, phone, [...other.backend.line, second])).toBeUndefined();
  }, 60_000);
});

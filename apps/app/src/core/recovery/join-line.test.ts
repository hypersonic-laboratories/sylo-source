// A device that joins with the recovery words, on an account that has a line (crypto objects spec, rule 357), as the recovery flow runs it:
// the served line is read only for a join the words sign for, the head goes to the backend with its statement in one request, and a line
// that couldn't be read signs nothing. The device and the backend stand in; the join itself is checked in core/device/line-device.test.ts.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice, type JoinInput, type JoiningDevice } from "../device/app-device.ts";
import type { OnLine } from "../people/own-line.ts";
import { memoryStore } from "../platform/device-store.ts";
import { createRecovery } from "./recovery.ts";

const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const HEAD = Uint8Array.of(4, 4);
const STATEMENT = Uint8Array.of(0x51);
const LINE: OnLine = { statements: [Uint8Array.of(0x50)], here: true };

async function world(
  options: {
    commits?: boolean;
    joinLine?: () => Promise<OnLine | { readonly code: string }>;
    refuses?: { error: string; detail?: string };
    /** What the device answers each join with instead of joining, in turn. */
    joins?: string[];
  } = {},
) {
  const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => 1_800_000_000_000, crypto: async () => instance, keys: null });
  const made = device.recoveryWords();
  if (made === undefined) {
    throw new Error("no words");
  }
  const posts: unknown[] = [];
  const asked: JoinInput[] = [];
  const state = { kept: 0, dropped: 0 };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url);
    if (init.method === "POST" && pathname === "/v1/bundle") {
      posts.push(JSON.parse(String(init.body)));
      return options.refuses === undefined
        ? Response.json({ seq: 1, id: encodeBase64url(new Uint8Array(32)) })
        : Response.json(options.refuses, { status: 400 });
    }
    if (pathname === "/v1/bundle") {
      return Response.json({ heads: [encodeBase64url(device.genesis)] });
    }
    if (pathname === "/v1/ark-wrap") {
      return Response.json({ wrap: encodeBase64url(made.wrap), id: encodeBase64url(new Uint8Array(32)), at: 1 });
    }
    return Response.json({ device: encodeBase64url(new Uint8Array(16)), platform: "ios", at: 1 });
  };
  const joining = (input: JoinInput): JoiningDevice => ({
    id: new Uint8Array(16),
    head: HEAD,
    // the device makes the head with its statement when the words sign for it on a line this place signs on
    ...(input.trust === true && input.line !== undefined && input.line.statements.length > 0 && input.line.here ? { line: STATEMENT } : {}),
    account: () => device.account(),
    requestProof: () => Uint8Array.of(1),
    coreVersion: 3,
    keep: async () => {
      state.kept += 1;
      return device;
    },
    drop: () => {
      state.dropped += 1;
    },
  });
  const recovery = createRecovery({
    target: { origin: ORIGIN, backendToken: async () => "token", fetch },
    platform: "ios",
    ...(options.commits === false ? {} : { commits: true }),
    ...(options.joinLine === undefined ? {} : { joinLine: options.joinLine }),
    devices: {
      current: async () => undefined,
      join: async (input) => {
        asked.push(input);
        const code = options.joins?.shift();
        return code === undefined ? { ok: true, joining: joining(input) } : { ok: false, code };
      },
      joined: async (kept) => {
        await kept.keep();
      },
    },
  });
  return { recovery, words: made.words, posts, asked, state };
}

describe("joining with the recovery words", () => {
  it("on a line: the line is read for the join, and the head goes with its statement in one request", async () => {
    const w = await world({ joinLine: async () => LINE });
    expect(await w.recovery.join(w.words)).toEqual({ ok: true });
    expect(w.asked[0]).toMatchObject({ trust: true, line: LINE });
    expect(w.posts).toEqual([{ head: encodeBase64url(HEAD), line: encodeBase64url(STATEMENT) }]);
    expect(w.state.kept).toBe(1);
  });

  it.each([
    ["network", "network"],
    ["rate_limited", "refused"],
    ["no_account", "refused"],
  ])("a line that couldn't be read (%s) signs nothing, and is said as what it was", async (code, kind) => {
    const w = await world({ joinLine: async () => ({ code }) });
    expect(await w.recovery.join(w.words)).toEqual({ ok: false, problem: { kind } });
    expect(w.asked).toEqual([]);
    expect(w.posts).toEqual([]);
  });

  it("a line that doesn't state the chain is read again with the chain, in case a head landed between the two reads", async () => {
    let reads = 0;
    const w = await world({
      joins: ["line_mismatch"],
      joinLine: async () => {
        reads += 1;
        return LINE;
      },
    });
    expect(await w.recovery.join(w.words)).toEqual({ ok: true });
    expect(reads).toBe(2);
    expect(w.asked).toHaveLength(2);
    expect(w.posts).toEqual([{ head: encodeBase64url(HEAD), line: encodeBase64url(STATEMENT) }]);
  });

  it("a join the device refuses for the line is refused: it never becomes a plain join behind the person's back", async () => {
    const w = await world({ joins: ["line_mismatch", "line_mismatch", "line_mismatch"], joinLine: async () => LINE });
    expect(await w.recovery.join(w.words)).toEqual({ ok: false, problem: { kind: "refused" } });
    expect(w.asked).toHaveLength(3);
    expect(w.posts).toEqual([]);
    const stale = await world({ joins: ["stale_line"], joinLine: async () => LINE });
    expect(await stale.recovery.join(stale.words)).toEqual({ ok: false, problem: { kind: "refused" } });
    expect(stale.asked).toHaveLength(1);
  });

  it("refused with its statement, the device is kept nowhere", async () => {
    const w = await world({ joinLine: async () => LINE, refuses: { error: "bundle_refused", detail: "stale_line" } });
    expect(await w.recovery.join(w.words)).toEqual({ ok: false, problem: { kind: "refused" } });
    expect(w.state).toEqual({ kept: 0, dropped: 1 });
  });

  it("on a computer the join is a plain one, with no statement to send", async () => {
    const w = await world({ joinLine: async () => ({ ...LINE, here: false }) });
    expect(await w.recovery.join(w.words)).toEqual({ ok: true });
    expect(w.posts).toEqual([{ head: encodeBase64url(HEAD) }]);
  });

  it("a build that reads no line, and one whose join the words don't sign for, ask and send exactly what they did", async () => {
    const off = await world();
    expect(await off.recovery.join(off.words)).toEqual({ ok: true });
    expect(off.asked[0]).not.toHaveProperty("line");
    expect(off.posts).toEqual([{ head: encodeBase64url(HEAD) }]);
    let read = 0;
    const plain = await world({
      commits: false,
      joinLine: async () => {
        read += 1;
        return LINE;
      },
    });
    expect(await plain.recovery.join(plain.words)).toEqual({ ok: true });
    expect(read).toBe(0);
    expect(plain.asked[0]).not.toHaveProperty("line");
    expect(plain.asked[0]).not.toHaveProperty("trust");
    expect(plain.posts).toEqual([{ head: encodeBase64url(HEAD) }]);
  });
});

import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { newServerKey, serverKeyPublic, serverKeyTool } from "./server-key.ts";
import { instance } from "./test/core.ts";

function streams(terminal = false) {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, streams: { out: { terminal, write: (text: string) => out.push(text) }, err: { write: (text: string) => err.push(text) } } };
}

const FINGERPRINT = /^[2-9A-HJ-NP-Z]{5}(?:-[2-9A-HJ-NP-Z]{5}){3}$/;

describe("a server's identity key", () => {
  it("is made by the crypto core: a 32-byte seed, and the identity, key id and fingerprint the core computes from it", async () => {
    const made = await newServerKey();
    expect(decodeBase64url(made.private)).toHaveLength(32);
    expect(decodeBase64url(made.public.identity)).toHaveLength(32);
    expect(decodeBase64url(made.public.server)).toHaveLength(32);
    expect(made.public.fingerprint).toMatch(FINGERPRINT);
    const core = await instance("production");
    const computed = core.serverFingerprint(decodeBase64url(made.public.identity) ?? new Uint8Array());
    expect(computed.ok && { server: computed.server, fingerprint: computed.fingerprint }).toEqual({
      server: decodeBase64url(made.public.server),
      fingerprint: made.public.fingerprint,
    });
    expect((await newServerKey()).public.server).not.toEqual(made.public.server);
  });

  it("reads back from its seed with the same public parts at every later start, and nothing from text that is no seed", async () => {
    const made = await newServerKey();
    expect(await serverKeyPublic(made.private)).toEqual(made.public);
    for (const text of ["", made.private.slice(1), `${made.private}=`, `${made.private.slice(0, 42)}+`, "x".repeat(43)]) {
      expect(await serverKeyPublic(text), text).toBeUndefined();
    }
  });
});

describe("the server-key tool", () => {
  it("writes a new key to a pipe as one line of JSON, and refuses a terminal", async () => {
    const piped = streams();
    expect(await serverKeyTool(["new"], piped.streams, () => Promise.resolve(""))).toBe(0);
    const line = JSON.parse(piped.out.join("")) as { private: string; public: { server: string } };
    expect(Object.keys(line).sort()).toEqual(["private", "public"]);
    const shown = streams(true);
    expect(await serverKeyTool(["new"], shown.streams, () => Promise.resolve(""))).toBe(2);
    expect(shown.out).toEqual([]);
  });

  it("reads a kept key's seed on stdin and writes its public parts alone, never the seed", async () => {
    const made = await newServerKey();
    const read = streams(true);
    expect(await serverKeyTool(["public"], read.streams, () => Promise.resolve(`${made.private}\n`))).toBe(0);
    expect(JSON.parse(read.out.join(""))).toEqual({ public: made.public });
    expect(read.out.join("")).not.toContain(made.private);
    const wrong = streams();
    expect(await serverKeyTool(["public"], wrong.streams, () => Promise.resolve("not a seed"))).toBe(2);
    expect(wrong.err.join("")).not.toContain("not a seed");
  });

  it("takes new or public and nothing else", async () => {
    for (const args of [[], ["make"], ["new", "x"], ["public", "seed"]]) {
      const run = streams();
      expect(await serverKeyTool(args, run.streams, () => Promise.resolve("")), args.join(" ")).toBe(2);
    }
  });
});

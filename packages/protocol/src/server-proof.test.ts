import { describe, expect, test } from "vitest";
import { encodeBase64url } from "./base64url.ts";
import {
  readServerProofAnswer,
  readServerProofRequest,
  SERVER_PROOF_CHARS,
  SERVER_PROOF_PATH,
  SERVER_PROOF_REQUEST_BYTES,
  serverProofAnswer,
  serverProofRequest,
} from "./server-proof.ts";

const NONCE = new Uint8Array(32).map((_, index) => index * 7);
const NONCE_TEXT = encodeBase64url(NONCE);

describe("a server proof's request", () => {
  test("is the nonce alone, as a device writes it, at the path every server answers on", () => {
    expect(SERVER_PROOF_PATH).toBe("/.well-known/sylo-server");
    const body = serverProofRequest(NONCE_TEXT);
    expect(body).toBe(JSON.stringify({ nonce: NONCE_TEXT }));
    expect(body.length).toBe(55);
    expect(body.length).toBeLessThanOrEqual(SERVER_PROOF_REQUEST_BYTES);
    expect(readServerProofRequest(body)).toEqual({ ok: true, nonce: NONCE });
  });

  test("takes strict JSON with whitespace, whatever order a writer's object keeps", () => {
    expect(readServerProofRequest(` {\n "nonce" : "${NONCE_TEXT}" } `)).toEqual({ ok: true, nonce: NONCE });
  });

  test("refuses what is not strict JSON holding an object as malformed", () => {
    for (const body of [
      "",
      "nonce",
      `["${NONCE_TEXT}"]`,
      `"${NONCE_TEXT}"`,
      "null",
      "1",
      `{"nonce":"${NONCE_TEXT}"`,
      `{"nonce":"a","nonce":"${NONCE_TEXT}"}`,
    ]) {
      expect(readServerProofRequest(body), body).toEqual({ ok: false, code: "malformed" });
    }
  });

  test("refuses any other member, and a nonce that isn't the canonical base64url of 32 bytes, as invalid_request", () => {
    for (const body of [
      "{}",
      `{"nonce":"${NONCE_TEXT}","origin":"https://example.com"}`,
      `{"__proto__":{},"nonce":"${NONCE_TEXT}"}`,
      `{"Nonce":"${NONCE_TEXT}"}`,
      `{"nonce":"${NONCE_TEXT}="}`,
      `{"nonce":"${NONCE_TEXT.slice(0, 42)}"}`,
      `{"nonce":"${NONCE_TEXT}A"}`,
      `{"nonce":"${encodeBase64url(new Uint8Array(31))}"}`,
      `{"nonce":"${encodeBase64url(new Uint8Array(33))}"}`,
      `{"nonce":"${NONCE_TEXT.slice(0, 42)}+"}`,
      `{"nonce":"${NONCE_TEXT.slice(0, 42)}/"}`,
      `{"nonce":32}`,
      `{"nonce":null}`,
      `{"nonce":["${NONCE_TEXT}"]}`,
    ]) {
      expect(readServerProofRequest(body), body).toEqual({ ok: false, code: "invalid_request" });
    }
  });

  test("refuses a nonce whose last character carries bits past its 32 bytes, as base64url writes one text per byte string", () => {
    // The 43rd character holds 4 bits of the last byte and 2 bits that must be zero.
    // biome-ignore lint/security/noSecrets: the base64url alphabet, which only looks random.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const loose = `${NONCE_TEXT.slice(0, 42)}${alphabet.charAt(alphabet.indexOf(NONCE_TEXT.at(-1) ?? "A") | 1)}`;
    expect(loose).not.toBe(NONCE_TEXT);
    expect(readServerProofRequest(JSON.stringify({ nonce: loose }))).toEqual({ ok: false, code: "invalid_request" });
  });
});

describe("a server proof's answer", () => {
  test("carries the proof in base64url, which a device reads back as it was sent", () => {
    const proof = new Uint8Array(300).map((_, index) => index % 251);
    const body = serverProofAnswer(proof);
    expect(body).toBe(JSON.stringify({ proof: encodeBase64url(proof) }));
    expect(readServerProofAnswer(JSON.parse(body))).toBe(encodeBase64url(proof));
  });

  test("fits a proof of the most bytes a server proof takes, and no more", () => {
    expect(encodeBase64url(new Uint8Array(4096)).length).toBe(SERVER_PROOF_CHARS);
    expect(readServerProofAnswer({ proof: encodeBase64url(new Uint8Array(4096)) })).toBeDefined();
    expect(readServerProofAnswer({ proof: encodeBase64url(new Uint8Array(4097)) })).toBeUndefined();
  });

  test("reads as no proof anything but 1 to 5462 characters of base64url in proof", () => {
    for (const body of [
      undefined,
      null,
      "proof",
      7,
      [],
      {},
      { proof: "" },
      { proof: 12 },
      { proof: "a+b" },
      { proof: "ab==" },
      { proof: "a b" },
      { error: "x" },
    ]) {
      expect(readServerProofAnswer(body), JSON.stringify(body) ?? "undefined").toBeUndefined();
    }
  });
});

import { describe, expect, it } from "vitest";

import { hex, hmacSha256, sha256, utf8 } from "./hmac";

const bytes = (text: string) => utf8(text);

describe("the page ids' HMAC-SHA-256", () => {
  it("gives the standards' own answers", () => {
    // FIPS 180-4's examples
    expect(hex(sha256(bytes("")))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hex(sha256(bytes("abc")))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hex(sha256(bytes("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")))).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
    // RFC 4231's test cases 1, 2 and 6 (a key longer than a block)
    expect(hex(hmacSha256(new Uint8Array(20).fill(0x0b), bytes("Hi There")))).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    expect(hex(hmacSha256(bytes("Jefe"), bytes("what do ya want for nothing?")))).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expect(hex(hmacSha256(new Uint8Array(131).fill(0xaa), bytes("Test Using Larger Than Block-Size Key - Hash Key First")))).toBe(
      "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
    );
  });

  it("agrees with the platform's at every length round a block's edges, and over names in any script", async () => {
    const { subtle } = globalThis.crypto;
    for (let n = 0; n < 200; n++) {
      const text = "é".repeat(n % 7) + "x".repeat(n);
      const plain = new TextEncoder().encode(text);
      expect(hex(sha256(bytes(text))), `${n}`).toBe(hex(new Uint8Array(await subtle.digest("SHA-256", plain))));
      const key = await subtle.importKey("raw", new TextEncoder().encode(`k${n}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      expect(hex(hmacSha256(bytes(`k${n}`), bytes(text))), `${n}`).toBe(hex(new Uint8Array(await subtle.sign("HMAC", key, plain))));
    }
    for (const name of ["ana", "joão", "東京", "🐕 rex", "ｱﾅ", "\uD800 lone"]) {
      expect(hex(utf8(name))).toBe(hex(new TextEncoder().encode(name)));
    }
  });
});

/**
 * SHA-256 (FIPS 180-4), small and synchronous: the digest where the platform's own (Web Crypto's `subtle`, which Hermes lacks) is missing or must not be waited
 * on. A page's keyed id (features/mepedia/pages/hmac.ts) and a fetched file's check (core/files/files.ts) are its two uses. Checked against the standards'
 * vectors (features/mepedia/pages/hmac.test.ts).
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const START = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/** Folds one 64-byte block of `view` at `base` into the state `h`, with `w` as the schedule's scratch. Plain locals and typed arrays only: Hermes has no JIT to hide anything else. */
function compress(h: Uint32Array, w: Uint32Array, view: DataView, base: number): void {
  for (let i = 0; i < 16; i++) {
    w[i] = view.getUint32(base + i * 4);
  }
  for (let i = 16; i < 64; i++) {
    const a = w[i - 15] as number;
    const b = w[i - 2] as number;
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    w[i] = (w[i - 16] as number) + s0 + (w[i - 7] as number) + s1;
  }
  let a = h[0] as number;
  let b = h[1] as number;
  let c = h[2] as number;
  let d = h[3] as number;
  let e = h[4] as number;
  let f = h[5] as number;
  let g = h[6] as number;
  let k = h[7] as number;
  for (let i = 0; i < 64; i++) {
    const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const t1 = (k + s1 + ch + (K[i] as number) + (w[i] as number)) | 0;
    const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    k = g;
    g = f;
    f = e;
    e = (d + t1) | 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + s0 + maj) | 0;
  }
  h[0] = (h[0] as number) + a;
  h[1] = (h[1] as number) + b;
  h[2] = (h[2] as number) + c;
  h[3] = (h[3] as number) + d;
  h[4] = (h[4] as number) + e;
  h[5] = (h[5] as number) + f;
  h[6] = (h[6] as number) + g;
  h[7] = (h[7] as number) + k;
}

/**
 * A SHA-256 taken in pieces: `update` with each chunk as it is read, `digest` once at the end. A file of any size is hashed holding one chunk, which is how a Drive upload
 * and a ranged download check the whole without the whole in memory.
 */
export class Sha256 {
  readonly #h = Uint32Array.from(START);
  readonly #w = new Uint32Array(64);
  /** Up to 63 bytes of the last chunk that did not fill a block. */
  readonly #tail = new Uint8Array(64);
  readonly #tailView = new DataView(this.#tail.buffer);
  #tailLength = 0;
  #length = 0;

  update(chunk: Uint8Array): this {
    this.#length += chunk.length;
    let at = 0;
    if (this.#tailLength > 0) {
      const take = Math.min(64 - this.#tailLength, chunk.length);
      this.#tail.set(chunk.subarray(0, take), this.#tailLength);
      this.#tailLength += take;
      at = take;
      if (this.#tailLength < 64) {
        return this;
      }
      compress(this.#h, this.#w, this.#tailView, 0);
      this.#tailLength = 0;
    }
    const whole = Math.floor((chunk.length - at) / 64) * 64;
    if (whole > 0) {
      const view = new DataView(chunk.buffer, chunk.byteOffset + at, whole);
      for (let base = 0; base < whole; base += 64) {
        compress(this.#h, this.#w, view, base);
      }
      at += whole;
    }
    this.#tail.set(chunk.subarray(at), 0);
    this.#tailLength = chunk.length - at;
    return this;
  }

  digest(): Uint8Array {
    const tail = this.#tail;
    tail[this.#tailLength] = 0x80;
    tail.fill(0, this.#tailLength + 1);
    if (this.#tailLength + 1 > 56) {
      compress(this.#h, this.#w, this.#tailView, 0);
      tail.fill(0);
    }
    const bits = this.#length * 8;
    this.#tailView.setUint32(56, Math.floor(bits / 0x100000000));
    this.#tailView.setUint32(60, bits >>> 0);
    compress(this.#h, this.#w, this.#tailView, 0);
    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) {
      outView.setUint32(i * 4, this.#h[i] as number);
    }
    return out;
  }
}

export function sha256(message: Uint8Array): Uint8Array {
  return new Sha256().update(message).digest();
}

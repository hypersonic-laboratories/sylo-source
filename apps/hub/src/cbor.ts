// The canonical CBOR a signed Hub head is made of (the crypto objects spec, rules 1 to 9), for the values a head holds: integers, bytes, text,
// arrays and maps. The reader that checks a head is the crypto core; this writes one, for the tool that signs it.

export type Value = number | Uint8Array | string | readonly Value[] | { readonly [member: string]: Value };

const MAX_INT = Number.MAX_SAFE_INTEGER;

function head(major: number, argument: number): Uint8Array {
  if (argument < 24) {
    return Uint8Array.of((major << 5) | argument);
  }
  for (const [info, size] of [
    [24, 1],
    [25, 2],
    [26, 4],
  ] as const) {
    if (argument < 256 ** size) {
      const out = new Uint8Array(1 + size);
      out[0] = (major << 5) | info;
      let rest = argument;
      for (let at = size; at >= 1; at -= 1) {
        out[at] = rest % 256;
        rest = Math.floor(rest / 256);
      }
      return out;
    }
  }
  const out = new Uint8Array(9);
  out[0] = (major << 5) | 27;
  const view = new DataView(out.buffer);
  view.setUint32(1, Math.floor(argument / 2 ** 32));
  view.setUint32(5, argument % 2 ** 32);
  return out;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    if (x !== y) {
      return x - y;
    }
  }
  return a.length - b.length;
}

/** `value` as canonical CBOR: shortest heads, map members in the bytewise order of their encoded keys. */
export function encode(value: Value): Uint8Array {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > MAX_INT) {
      throw new RangeError("a head holds integers from 0 to 2^53 - 1");
    }
    return head(0, value);
  }
  if (value instanceof Uint8Array) {
    return join([head(2, value.length), value]);
  }
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value);
    return join([head(3, text.length), text]);
  }
  if (Array.isArray(value)) {
    return join([head(4, value.length), ...value.map(encode)]);
  }
  const pairs = Object.entries(value as { readonly [member: string]: Value }).map(([key, item]) => [encode(key), encode(item)] as const);
  pairs.sort((a, b) => compare(a[0], b[0]));
  return join([head(5, pairs.length), ...pairs.flat()]);
}

/** One value of the subset `encode` writes, read back. It trusts its input to be well formed: the core is the reader that checks. */
export function decode(bytes: Uint8Array): Value {
  let at = 0;
  const take = (count: number): Uint8Array => {
    const chunk = bytes.slice(at, at + count);
    at += count;
    return chunk;
  };
  const argumentOf = (info: number): number => {
    if (info < 24) {
      return info;
    }
    return take(2 ** (info - 24)).reduce((sum, byte) => sum * 256 + byte, 0);
  };
  const read = (): Value => {
    const first = take(1)[0] as number;
    const major = first >> 5;
    const argument = argumentOf(first & 31);
    switch (major) {
      case 0:
        return argument;
      case 2:
        return take(argument);
      case 3:
        return new TextDecoder().decode(take(argument));
      case 4:
        return Array.from({ length: argument }, read);
      case 5:
        return Object.fromEntries(Array.from({ length: argument }, () => [read() as string, read()] as const));
      default:
        throw new RangeError("a type this reader doesn't hold");
    }
  };
  return read();
}

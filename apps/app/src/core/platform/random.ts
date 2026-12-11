// The app's one source of secure random bytes and ids. Browsers and Node have Web Crypto; React Native's Hermes has none, but Expo's native
// runtime installs a v4 UUID generator backed by the platform's secure source (NSUUID on iOS, java.util.UUID's SecureRandom on Android).

interface ExpoGlobal {
  readonly expo?: { readonly uuidv4?: () => string };
}

/** Web Crypto's two calls the app makes, either of which an engine may lack. */
type WebCrypto = Partial<Pick<Crypto, "getRandomValues" | "randomUUID">>;

/** A v4 UUID's 16 bytes, of which 6 and 8 hold its version and variant: the other 14 are wholly random. */
const UUID_RANDOM_BYTES = [0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15];
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function webCrypto(): WebCrypto | undefined {
  const found: unknown = Reflect.get(globalThis, "crypto");
  return typeof found === "object" && found !== null ? (found as WebCrypto) : undefined;
}

function nativeUuid(): () => string {
  const native = (globalThis as ExpoGlobal).expo?.uuidv4;
  if (native === undefined) {
    throw new Error("No secure random source on this platform");
  }
  return native;
}

/** `length` secure random bytes: Web Crypto's where there is one, else 14 from each of the platform's v4 UUIDs. */
export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const web = webCrypto();
  if (typeof web?.getRandomValues === "function") {
    web.getRandomValues(bytes);
    return bytes;
  }
  const uuid = nativeUuid();
  let filled = 0;
  while (filled < length) {
    const text = uuid();
    if (!UUID_V4.test(text)) {
      throw new Error("The platform's UUID isn't a v4 UUID");
    }
    const hex = text.replaceAll("-", "");
    for (const index of UUID_RANDOM_BYTES.slice(0, length - filled)) {
      bytes[filled] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
      filled += 1;
    }
  }
  return bytes;
}

/** A random v4 UUID, for client message ids and request ids. */
export function newId(): string {
  const web = webCrypto();
  if (typeof web?.randomUUID === "function") {
    return web.randomUUID();
  }
  return nativeUuid()();
}

/** A number in [0, 1) for spreading out reconnects; it needs no secrecy, only that devices don't retry in step. */
export function randomFraction(): number {
  return Number.parseInt(newId().replaceAll("-", "").slice(0, 8), 16) / 2 ** 32;
}

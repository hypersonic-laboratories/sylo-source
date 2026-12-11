// Globals this package uses that Workers, Node and the apps all provide, declared only as far as it uses them, so no runtime's other APIs leak
// in. Fetch isn't among them: whoever makes a call hands in its own (`PlatformFetch`).

interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  throwIfAborted(): void;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

declare var AbortSignal: {
  prototype: AbortSignal;
  /** A signal that aborts as soon as any of `signals` does, with its reason. */
  any(signals: AbortSignal[]): AbortSignal;
  /** A signal that aborts after `ms` milliseconds. */
  timeout(ms: number): AbortSignal;
};

interface TextEncoder {
  encode(input?: string): Uint8Array;
}

declare var TextEncoder: {
  prototype: TextEncoder;
  new (): TextEncoder;
};

interface TextDecoder {
  decode(input?: Uint8Array): string;
}

declare var TextDecoder: {
  prototype: TextDecoder;
  /** Throws a RangeError for a label the runtime doesn't support. */
  new (label?: string): TextDecoder;
};

/** Web Crypto: only the hash PKCE's challenge takes (RFC 7636) and the random bytes of a flow's verifier. Neither is Sylo protocol crypto. */
interface SubtleCrypto {
  digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>;
}

interface Crypto {
  readonly subtle: SubtleCrypto;
  getRandomValues<T extends Uint8Array>(array: T): T;
}

declare var crypto: Crypto;

/** Base64 of a string of Latin-1 characters, and back, which Workers, Node and the apps all provide. */
declare function btoa(data: string): string;
declare function atob(data: string): string;

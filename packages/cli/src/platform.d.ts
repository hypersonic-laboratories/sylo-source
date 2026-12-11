// Globals this package uses that Workers and Node both provide, declared only as far as it uses them, so neither runtime's other APIs leak in.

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
};

/** The WHATWG URL parser, which both runtimes share; only what the guarded fetch and the fetch's standing read. */
// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URL {
  readonly href: string;
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly host: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  readonly searchParams: URLSearchParams;
}

declare var URL: {
  prototype: URL;
  new (url: string, base?: string): URL;
};

/** A query or a fragment read as its pairs, as `fetch-standing.ts` reads a vendor's frame. */
// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URLSearchParams {
  get(name: string): string | null;
}

// biome-ignore lint/style/useNamingConvention: the platform's own name.
declare var URLSearchParams: {
  prototype: URLSearchParams;
  new (init?: string): URLSearchParams;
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
  /** Throws a RangeError for a label the runtime doesn't support. `fatal` makes `decode` throw a TypeError for bytes that aren't UTF-8. */
  new (label?: string, options?: { readonly fatal?: boolean }): TextDecoder;
};

/** A timer, for the short wait before a read is asked a second time (`provider-answer.ts`). */
declare function setTimeout(callback: () => void, delay?: number): unknown;
declare function clearTimeout(timer: unknown): void;

/** Base64 of a string of bytes, one per code unit from U+0000 to U+00FF; throws for anything else. */
declare function btoa(data: string): string;

/** The bytes of base64 text, as a string of one code unit each; throws for text that isn't base64. */
declare function atob(data: string): string;

/** Web Crypto: only the SHA-256 of a file's bytes and the random bytes of a MIME boundary. Neither is keyed or Sylo protocol crypto. */
interface SubtleCrypto {
  digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>;
}

interface Crypto {
  readonly subtle: SubtleCrypto;
  getRandomValues<T extends Uint8Array>(array: T): T;
}

declare var crypto: Crypto;

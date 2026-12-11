// Globals this package uses that Workers, Node and the apps all provide, declared only as far as it uses them. Web Crypto is here for the bundle's
// plain SHA-256 hash, which keys nothing and opens nothing.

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
  new (label?: string, options?: { fatal?: boolean }): TextDecoder;
};

// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URL {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly origin: string;
}

declare var URL: {
  prototype: URL;
  new (url: string, base?: string): URL;
};

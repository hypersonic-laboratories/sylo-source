// Web APIs the Feed's checks use that Workers and Node both provide, declared only as far as they are used, as `platform.d.ts` does.

/** The page address parser: what `canonicalUrl` reads of a parsed address. */
// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URL {
  readonly protocol: string;
  readonly port: string;
  readonly pathname: string;
  readonly search: string;
}

/** Web Crypto: only the SHA-256 a page's key is made from. It is not Sylo protocol crypto. */
interface SubtleCrypto {
  digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer>;
}

interface Crypto {
  readonly subtle: SubtleCrypto;
}

declare var crypto: Crypto;

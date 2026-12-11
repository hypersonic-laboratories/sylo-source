// Globals this package uses that Workers and Node both provide, declared only as far as it uses them, so neither runtime's other APIs leak in.

interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  throwIfAborted(): void;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

interface AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

declare var AbortController: {
  prototype: AbortController;
  new (): AbortController;
};

declare function setTimeout(callback: () => void, delay?: number): unknown;
declare function clearTimeout(timer: unknown): void;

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

/** The WHATWG URL parser, which both runtimes share; only what a step's site reads. */
// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URL {
  readonly hostname: string;
  readonly host: string;
  readonly protocol: string;
  readonly pathname: string;
}

declare var URL: {
  prototype: URL;
  new (url: string, base?: string | URL): URL;
};

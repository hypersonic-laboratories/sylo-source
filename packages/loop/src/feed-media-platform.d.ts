// The parts of the WHATWG URL parser the Feed's picture rules read, declared only as far as they are used, as `feed-platform.d.ts` does.

// biome-ignore lint/style/useNamingConvention: the platform's own name, which this declaration merges with.
interface URL {
  readonly href: string;
  readonly username: string;
  readonly password: string;
}

// The signer's log: one line per event, made only from fields this file validates. A value has to be a hash, an id of a known shape, a number or one of a short list of words, so a key's bytes
// or a file's text handed to a logger cannot reach the sink (the field rule: ids, counts, codes, durations; never content).

export type Sink = (line: string) => void;

const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const WORD = /^[a-z][a-z0-9-]{0,39}$/u;
/** An entry id as the community grammar has it. */
const ID = /^(?=.{1,48}$)[a-z][a-z0-9]*(?:-[a-z0-9]+){0,15}$/u;

export interface Event {
  readonly event: "signed" | "unchanged" | "refused" | "left-out" | "upload" | "halt";
  readonly env?: "staging" | "production";
  readonly seq?: number;
  readonly generation?: number;
  /** The index hash (64 hex digits). */
  readonly index?: string;
  /** The two commits the build was made from (40 hex digits each). */
  readonly monorepo?: string;
  readonly community?: string;
  readonly entry?: string;
  readonly version?: number;
  readonly count?: number;
  /** A short code, such as `no-report`. */
  readonly code?: string;
}

const checks: Readonly<Record<keyof Event, (value: unknown) => boolean>> = {
  event: (v) => typeof v === "string" && WORD.test(v),
  env: (v) => v === "staging" || v === "production",
  seq: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
  generation: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
  index: (v) => typeof v === "string" && /^[0-9a-f]{64}$/u.test(v),
  monorepo: (v) => typeof v === "string" && HEX.test(v),
  community: (v) => typeof v === "string" && HEX.test(v),
  entry: (v) => typeof v === "string" && ID.test(v),
  version: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
  count: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
  code: (v) => typeof v === "string" && WORD.test(v),
};

/** The line for an event: each field that is not of its shape is dropped and named by its key alone (`bad=<names>`), its value never. */
export function line(event: Event, now: () => Date = () => new Date()): string {
  const parts = [`at=${now().toISOString()}`];
  const bad: string[] = [];
  for (const [name, value] of Object.entries(event)) {
    const check = checks[name as keyof Event];
    if (check?.(value) === true) {
      parts.push(`${name}=${String(value)}`);
    } else {
      bad.push(name in checks ? name : "unknown");
    }
  }
  return bad.length === 0 ? parts.join(" ") : `${parts.join(" ")} bad=${[...new Set(bad)].join(",")}`;
}

export function logger(sink: Sink, now?: () => Date): (event: Event) => void {
  return (event) => sink(line(event, now));
}

// The bot's log: one line per event, made only from fields this file validates, so a file's text or a token handed to the logger cannot reach the sink (the field rule: ids,
// counts, codes; never content). The same rule as the signer's log, kept here so the bot has no import from the signer's tree.

export type Sink = (line: string) => void;

const WORD = /^[a-z][a-z0-9-]{0,39}$/u;
const HEX = /^[0-9a-f]{40}$/u;
const ID = /^(?=.{1,48}$)[a-z][a-z0-9]*(?:-[a-z0-9]+){0,15}$/u;

export interface Event {
  readonly event: string;
  /** The pull request's number. */
  readonly pr?: number | undefined;
  readonly head?: string | undefined;
  readonly entry?: string | undefined;
  readonly version?: number | undefined;
  readonly count?: number | undefined;
  readonly code?: string | undefined;
}

const checks: Readonly<Record<keyof Event, (value: unknown) => boolean>> = {
  event: (v) => typeof v === "string" && WORD.test(v),
  pr: (v) => Number.isSafeInteger(v) && (v as number) > 0,
  head: (v) => typeof v === "string" && HEX.test(v),
  entry: (v) => typeof v === "string" && ID.test(v),
  version: (v) => Number.isSafeInteger(v) && (v as number) > 0,
  count: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
  code: (v) => typeof v === "string" && WORD.test(v),
};

/** A line of `name=value` words, in the fixed order of the checks; a field that does not have its shape is dropped, and a line with no valid `event` is not written. */
export function formatLine(event: Event): string | undefined {
  const fields = event as unknown as Record<string, unknown>;
  const parts: string[] = [];
  for (const [name, valid] of Object.entries(checks)) {
    const value = fields[name];
    if (value !== undefined && valid(value)) {
      parts.push(`${name}=${String(value)}`);
    }
  }
  return parts[0]?.startsWith("event=") ? parts.join(" ") : undefined;
}

export function logger(sink: Sink): (event: Event) => void {
  return (event) => {
    const line = formatLine(event);
    if (line !== undefined) {
      sink(line);
    }
  };
}

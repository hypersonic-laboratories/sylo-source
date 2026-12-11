// An origin as the crypto objects spec writes one (its rule 124): the vault's logins name the origins they may be filled on, a fill the
// origins it may be typed in, and the browser box reads a frame's origin as Chrome serializes it. Compared as text, byte for byte.

/** The longest origin: `https://`, a host of 253 characters, `:` and a port of 5 digits. */
export const MAX_ORIGIN_LENGTH = 267;

const ORIGIN = /^https:\/\/([a-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DIGITS = /^[0-9]+$/;
const MAX_LABELS = 127;

/**
 * Whether `text` is an origin of rule 124: lowercase `https://`, a host of 2 to 127 labels (no trailing dot, its last label not all digits,
 * so no IPv4 address), and a port only when it isn't 443. An `xn--` label is an A-label, kept as written.
 */
export function isOrigin(text: string): boolean {
  return text.length <= MAX_ORIGIN_LENGTH && hostAndPortFit(ORIGIN.exec(text));
}

/** Whether `text` is a host as rule 124 writes one, with no scheme and no port: where a card goes (the crypto objects spec, rule 152). */
export function isHost(text: string): boolean {
  return text.length <= 253 && !text.includes(":") && hostAndPortFit(ORIGIN.exec(`https://${text}`));
}

// The host's labels and the port within their bounds; a typed null, since `exec` finds no match on most text.
function hostAndPortFit(match: RegExpExecArray | null): boolean {
  const [host, port] = [match?.[1], match?.[2]];
  const labels = host?.split(".") ?? [];
  const last = labels.at(-1) ?? "";
  const hostFits = labels.length >= 2 && labels.length <= MAX_LABELS && labels.every((label) => LABEL.test(label)) && !DIGITS.test(last);
  return hostFits && (port === undefined || (Number(port) <= 65_535 && port !== "443"));
}

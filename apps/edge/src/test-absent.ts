/**
 * Whether `text` holds `secret`. A short number counts only as a number of its own: not inside a longer run of digits, where a millisecond
 * timestamp (13 digits, different at every run) holds any four digits some day, and a test that looks for a card's last four in a record would fail
 * on the clock. Anything else is looked for as it is.
 */
export function holds(text: string, secret: string): boolean {
  return /^\d+$/.test(secret) ? new RegExp(`(?<!\\d)${secret}(?!\\d)`).test(text) : text.includes(secret);
}

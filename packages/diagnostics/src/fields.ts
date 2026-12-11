// The field rule for what leaves a process for operators to read: logs and error events carry ids, codes, counts, durations and flags, never
// text a person wrote or read. One rule for the Workers and the backend, so a field allowed in one place is allowed in all.

export type FieldValue = string | number | boolean;

const FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A field's name: snake_case, as every component's logs and error tags spell them. */
export function isFieldName(name: string): boolean {
  return FIELD_NAME.test(name);
}

/**
 * A code: 1 to 64 letters, digits and `_ . : -`, such as `network`, `web.read` or `ECONNRESET`. No sentence fits, but a token can: only a field
 * whose name says it holds a code may hold a string at all.
 */
export function isCode(value: unknown): value is string {
  return typeof value === "string" && CODE.test(value);
}

/** What a content-free field may hold: a finite number, a boolean or a code. */
export function isFieldValue(value: unknown): value is FieldValue {
  return typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || isCode(value);
}

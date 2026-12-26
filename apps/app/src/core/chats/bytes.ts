/** Whether two byte strings are the same; none of these is secret. */
export function sameBytes(one: Uint8Array, two: Uint8Array): boolean {
  return one.length === two.length && one.every((byte, at) => byte === two[at]);
}

/** The id or the running hash of nothing: 32 zero bytes. */
export const nothing = (): Uint8Array => new Uint8Array(32);

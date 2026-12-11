/** Sample-data and test builds log the send's steps (EXPO_PUBLIC_SYLO_PROBE=1, inlined at build, so nothing else carries them): the logcat/console line is `IMF <step> ...`. */
export const PROBE = process.env.EXPO_PUBLIC_SYLO_PROBE === "1";

export function probe(line: string) {
  if (PROBE) console.log(`IMF ${line}`);
}

/** A move the app makes on the thread (sample builds): `M <who> <what>`, so a pin that comes back can be traced to its mover. */
export function mover(who: string, what = "") {
  if (PROBE) console.log(`IMF M ${who} ${what}`.trimEnd());
}

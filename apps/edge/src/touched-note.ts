// The note the person's previous message kept, changed or repeated (lab): the one their next message may mean without naming it ("actually it's Dr Leigh"). It is kept as an id,
// set after the write that made, changed or repeated it, so an upkeep refile that moves a note's time or message never loses it.

export interface TouchedNote {
  readonly thread: string;
  readonly seq: number;
  readonly at: number;
  readonly id: number;
}

/** The id the held record names, when it is a record of this thread older than the message `before`, within `life`, of a note that is live; undefined otherwise. */
export function touchedId(
  held: unknown,
  now: { readonly thread: string; readonly before: number; readonly at: number; readonly life: number },
  live: readonly { readonly id: number; readonly faded?: boolean }[],
): number | undefined {
  const touched = typeof held === "object" && held !== null ? (held as Partial<Record<keyof TouchedNote, unknown>>) : undefined;
  if (
    touched === undefined ||
    touched.thread !== now.thread ||
    typeof touched.seq !== "number" ||
    touched.seq >= now.before ||
    typeof touched.at !== "number" ||
    now.at - touched.at > now.life ||
    typeof touched.id !== "number"
  ) {
    return undefined;
  }
  const { id } = touched;
  return live.some((note) => note.id === id && note.faded !== true) ? id : undefined;
}

/** Which tasks get a progress bar, and what kind (the drawing is ./ProgressBar.tsx). */

/** What a task's bar is: none, a number, or the line that has no number. */
export type Bar = { readonly kind: "none" } | { readonly kind: "percent"; readonly percent: number } | { readonly kind: "working" };

/** Running tasks always have one; a task that waits on you has one only with a number (it is not working); a finished task has none. */
export function barOf(state: "running" | "waiting" | "over", percent: number | undefined): Bar {
  if (state === "over") return { kind: "none" };
  if (percent !== undefined) return { kind: "percent", percent };
  return state === "running" ? { kind: "working" } : { kind: "none" };
}

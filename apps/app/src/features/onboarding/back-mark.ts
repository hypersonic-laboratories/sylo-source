// Pure, no imports: node tests load it by relative path.
/** The search param that marks a step opened by `backTo` (./back-to.ts): its replace comes in as a pop. */
export const BACK_MARK = "back";

/** Whether a step's route was opened by `backTo`. */
export function openedByBack(params: object | undefined): boolean {
  return (params as Record<string, unknown> | undefined)?.[BACK_MARK] === "1";
}

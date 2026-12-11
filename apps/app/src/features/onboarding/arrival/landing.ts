// Pure, no imports: node tests load it by relative path.
/**
 * When the intro's script may start (./Arrival.tsx). The stack fades the page in over the one before it (signing in:
 * screens/(onboarding)/_layout.tsx), and the script used to start as the page mounted, so the mark opened under that fade: by the time the page
 * was whole the facets had parted and the light was out, seen through the sealed code still leaving. Two motions at once, and the opening
 * beat lost. The closed mark comes in with the fade and opens once the fade has landed.
 *
 * - A phone or tablet: once the stack says the transition is over, or after `LAND_CAP_MS` if it never says so.
 * - Where the app opens on the intro (a dev launch): at once. Nothing fades there: the launch screen hands the mark over (design/splash.ts).
 * - The web: at once. Its stack draws no transition (StepFade's own short fade is the page's).
 */

/** The longest the script waits for the stack's fade (ms): past its 350, with room for a slow first frame. */
export const LAND_CAP_MS = 500;

/** Whether the script starts as the page mounts, with no fade to wait for. */
export function startsAtOnce(platform: string, opensOnIt: boolean): boolean {
  return platform === "web" || opensOnIt;
}

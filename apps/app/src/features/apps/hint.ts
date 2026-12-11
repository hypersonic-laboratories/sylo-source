/** What Manage apps says under its preview after a move: who a full dock gave up, in the words of the surface the person is on (nav/surface.ts). */
import { displacedHint } from "@/nav/apps";
import type { Surface } from "@/nav/surface";

/** The line for a move that sent the app named `displaced` out of a full dock, or none when nothing was displaced. */
export function movedHint(displaced: string | null, surface: Surface): string | null {
  return displaced === null ? null : displacedHint(displaced, surface);
}

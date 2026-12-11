import { ALL_COMMAND_CAPS, type CommandCap } from "@sylo/cli/catalog";

/** The capabilities a turn carries: all of them, with `music` kept only where the place has a maker (a key, or the fake outside production). */
export function capsOffered(musicOffered: boolean): ReadonlySet<CommandCap> {
  return new Set([...ALL_COMMAND_CAPS].filter((cap) => cap !== "music" || musicOffered));
}

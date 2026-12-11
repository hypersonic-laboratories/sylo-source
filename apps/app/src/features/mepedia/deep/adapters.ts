/** The apps whose export is a folder of files rather than a list of conversations, each read by its own adapter (./bundle). One line to add an app. */
import type { Adapter } from "./bundle";
import { muse } from "./muse";

export const ADAPTERS: readonly Adapter[] = [muse];

/** The adapter whose app made this archive, by the shape of its names; none for an export of conversations. */
export const adapterFor = (paths: readonly string[]): Adapter | undefined => ADAPTERS.find((each) => each.matches(paths));

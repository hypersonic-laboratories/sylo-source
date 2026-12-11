import type { MusicTrack } from "@sylo/protocol/client/music";

import { recentlyAdded } from "./model";

/** How many songs "Recently added" holds: the tile's count and the list it opens are both this list's length. */
export const RECENT_MAX = 50;

export const recent = (tracks: readonly MusicTrack[]): MusicTrack[] => recentlyAdded(tracks, RECENT_MAX);

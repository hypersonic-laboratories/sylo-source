/** The app's own kept places (./kept-place.ts), in the app's settings store; writes wait a moment so a scroll or a burst of navigation is one write. */

import { bindPlaceStore } from "@/features/chat/retain-place";
import { kv } from "@/state/storage";
import { createKeptPlaces } from "./kept-place";

const WRITE_DELAY_MS = 400;

export const keptPlaces = createKeptPlaces(
  { getString: (key) => kv.getString(key), set: (key, value) => kv.set(key, value), remove: (key) => kv.remove(key) },
  Date.now,
  (write) => {
    setTimeout(write, WRITE_DELAY_MS);
  },
);

// a chat left part way up is put back there after a restart: its place is the message's id and px, kept beside the lists' (./kept-place.ts)
bindPlaceStore({
  load(key) {
    const kept = keptPlaces.kept().chats[key];
    return kept === undefined
      ? undefined
      : { id: kept.id, offset: kept.offset, last: kept.last, near: kept.near, ...(kept.begins ? { begins: kept.begins } : {}) };
  },
  save(key, place) {
    keptPlaces.keepChat(
      key,
      place === null
        ? null
        : {
            id: place.id,
            offset: place.offset,
            near: [...(place.near ?? [])],
            ...(place.last === undefined ? {} : { last: place.last }),
            ...(place.begins ? { begins: place.begins } : {}),
          },
    );
  },
});

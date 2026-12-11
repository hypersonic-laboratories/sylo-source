/**
 * The shape Mepedia's front had when it was last read (./view `frontShape`): whether there were pages beside yours. While the next first
 * read is on its way, the front is drawn in that shape (the quiet globe, with the room the lede and chips will take kept clear), so the
 * globe doesn't move when the read lands. One flag, nothing about the pages themselves. MMKV; localStorage on the web.
 */
import { kv } from "@/state/storage";

const LAST_FRONT = "sylo.mepedia.front.world";

/** Whether the front last showed pages beside yours; undefined before Mepedia has ever been read on this device. */
export function lastFrontWorld(): boolean | undefined {
  return kv.getBoolean(LAST_FRONT);
}

export function rememberFrontWorld(world: boolean): void {
  if (kv.getBoolean(LAST_FRONT) !== world) kv.set(LAST_FRONT, world);
}

/**
 * Where the web (and the Mac, Windows and Linux apps) keeps a person's backgrounds: a shelf of its own in IndexedDB beside the app's cache
 * (core/cache/cache.ts `webShelfBeside`), handed out only while the cache is open and wiped with it. Nothing on it is a picture in the clear: on a
 * device's page each one is an envelope the device sealed (design/backdrop/keeper.ts), and on a web login's page, whose seal seals nothing, the shelf
 * itself encrypts under the login's own key, as the cache's shelf does. A phone takes ./shelf.native.ts.
 *
 * Where the browser gives no IndexedDB (a private window, storage switched off), the shelf is the page's memory: the last four are there to switch
 * between, and a reload starts with none.
 */
import { webShelfBeside } from "@/core/cache/cache";
import { BACKGROUNDS_SHELF } from "@/core/cache/shelf";
import type { PictureSeal, PictureShelf } from "@/design/backdrop/keeper";

/**
 * The most one envelope may be. A background is kept as a JPEG of at most 2560 on its long side and a softened copy of at most 1080 on its short one
 * (design/backdrop/import.ts): about a megabyte and a half together. This is a bound, far above that, so nothing else can fill the disk from here.
 */
export const MOST_BYTES = 6 * 1024 * 1024;

export type OpenedShelf = {
  shelf: PictureShelf;
  /** What is kept here is still there at the next launch. */
  lasting: boolean;
  /**
   * Another tab of this app has the same shelf (a browser): `changed` tells the others once what was changed here is written, and `elsewhere`
   * hears them, with the shelf already read again from the disk when the listener is called. Two tabs each wrote the whole list as they knew it,
   * so a picture added in one was lost when the other next changed anything.
   */
  changed?: () => void;
  elsewhere?: (listener: () => void) => () => void;
};

const CHANNEL = "sylo-backgrounds";
const CHANGED = "changed";
function tabs(): BroadcastChannel | undefined {
  try {
    if (typeof BroadcastChannel !== "function") return undefined;
    const channel = new BroadcastChannel(CHANNEL);
    // never what keeps a process alive (Node, in tests)
    (channel as { unref?: () => void }).unref?.();
    return channel;
  } catch {
    return undefined;
  }
}

function memoryShelf(): PictureShelf {
  const held = new Map<string, Uint8Array>();
  return {
    read: (name) => held.get(name),
    write: (name, bytes) => {
      held.set(name, bytes);
      return true;
    },
    remove: (name) => {
      held.delete(name);
    },
    list: () => [...held.keys()],
    clear: () => held.clear(),
  };
}

/**
 * The shelf for backgrounds sealed with `seal`, which is the seal the app's cache just opened under. Never throws. The shelf on the disk is used only
 * with the very seal it was handed out for: anything else (a development build's stand-in seal, a cache that changed hands while it loaded) keeps to
 * the page's memory.
 */
export async function openShelf(seal: PictureSeal): Promise<OpenedShelf> {
  try {
    const beside = await webShelfBeside(BACKGROUNDS_SHELF);
    if (beside !== undefined && beside.sealer === seal) {
      const { shelf } = beside;
      const channel = tabs();
      return {
        lasting: true,
        changed: () => {
          void shelf.settled().then(() => {
            try {
              channel?.postMessage(CHANGED);
            } catch {
              // a channel closed under us: the other tab reads the disk at its next load
            }
          });
        },
        elsewhere: (listener) => {
          if (channel === undefined) return () => undefined;
          let on = true;
          const heard = (event: MessageEvent) => {
            if (event.data !== CHANGED) return;
            void shelf.reload().then((read) => {
              if (on && read) listener();
            });
          };
          channel.addEventListener("message", heard);
          return () => {
            on = false;
            channel.removeEventListener("message", heard);
            channel.close();
          };
        },
        shelf: {
          read: (name) => shelf.getBytes(name),
          write: (name, bytes) => {
            if (bytes.length > MOST_BYTES) return false;
            shelf.setBytes(name, bytes);
            return true;
          },
          remove: (name) => shelf.remove(name),
          list: () => shelf.keys(),
          clear: () => shelf.clear(),
        },
      };
    }
  } catch {
    // kept for the page only
  }
  return { lasting: false, shelf: memoryShelf() };
}

/** Clears what an earlier run kept where this one never opened it. On the web the cache's own wipe does it (core/cache/cache.ts), loaded or not. */
export function clearShelf(): void {}

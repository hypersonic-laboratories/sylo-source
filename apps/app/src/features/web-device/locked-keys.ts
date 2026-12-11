import type { WebLockKeys } from "../library/locked/web-lock-host";
import type { KeyPageController } from "./controller.ts";
import type { KeyFrameClient } from "./key-frame.ts";

/**
 * The key page as Locked's web host uses it: each of Locked's ceremonies runs with the panel up, so the page's sheet has a frame to draw in, and an opening on a locked page
 * unlocks it first in the same panel (the page's own unlock sheet, then the opening's), so the person never has to leave Locked for Settings.
 */
export function lockedKeyPage(page: { readonly client: KeyFrameClient; readonly controller: KeyPageController }): WebLockKeys {
  const { client, controller } = page;
  return {
    get state() {
      return client.state;
    },
    onState: (listener) => client.onState(listener),
    lockedForget: () => client.lockedForget(),
    lockedKeep: (held) => controller.ceremony(() => client.lockedKeep(held)),
    lockedSign: (ask) => controller.ceremony(() => client.lockedSign(ask)),
    lockedOpen: (named) =>
      controller.ceremony(async () => {
        if (client.state === "locked") {
          const unlocked = await client.unlock();
          if (!unlocked.ok) return unlocked;
        }
        return client.lockedOpen(named);
      }),
  };
}

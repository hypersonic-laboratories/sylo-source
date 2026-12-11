/**
 * Keeps the paint slot (core/cache/paint-slot.ts) up to date for the web's companion login, in the app. A snapshot (./snapshot.ts) is written only when
 * the main chat is on screen, laid out at its newest message (./link.ts `chatAtEnd`), after the page has been quiet for `QUIET_MS` and the browser is idle, and at
 * once when the tab is hidden. A cache that is closed takes nothing (`write` answers false); a wipe (sign-out, another account, a login's end) stops the keeper for
 * good, so nothing of the last owner can reach the next one's shelf from here.
 *
 * Started only where the companion's cache opens (session/SessionBridge.tsx), never on a device's path: a phone or the interim web device keeps no slot.
 */
import type { PaintSlot } from "../../core/cache/paint-slot.ts";

/** How long the page must be still before a snapshot is taken. */
export const QUIET_MS = 2000;

export interface KeeperDeps {
  /** The snapshot of the page now, or undefined when it should not be kept. */
  readonly take: () => PaintSlot | undefined;
  /** Writes the slot into the cache; false when the cache is closed or does not keep it. */
  readonly write: (slot: PaintSlot) => boolean;
  readonly isOpen: () => boolean;
  /** The chat is on screen at its newest message. */
  readonly isChatAtEnd: () => boolean;
  /** Hears the chat's end change. */
  readonly onChatAtEnd: (listener: () => void) => () => void;
  /** Hears any change in the page (a mutation of `#root`). */
  readonly onChange: (listener: () => void) => () => void;
  /** Hears the tab go hidden. */
  readonly onHidden: (listener: () => void) => () => void;
  /** Hears the cache wiped. */
  readonly onWipe: (listener: () => void) => () => void;
  /** Runs `run` when the browser is idle (soon at the latest); returns the way to cancel. */
  readonly idle: (run: () => void) => () => void;
  readonly later: (run: () => void, ms: number) => () => void;
}

/** What identifies a snapshot's content apart from when it was taken, so an unchanged page is not encrypted and written again. */
const contentOf = (slot: PaintSlot): string => JSON.stringify([slot.width, slot.scheme, slot.style, slot.tree]);

export function startKeeper(deps: KeeperDeps): () => void {
  let isStopped = false;
  let kept: string | undefined;
  let cancelTimer = () => {};
  let cancelIdle = () => {};

  const attempt = () => {
    if (isStopped || !deps.isOpen() || !deps.isChatAtEnd()) {
      return;
    }
    const slot = deps.take();
    if (slot === undefined) {
      return;
    }
    const content = contentOf(slot);
    if (content === kept) {
      return;
    }
    if (deps.write(slot)) {
      kept = content;
    }
  };
  const schedule = () => {
    if (isStopped) {
      return;
    }
    cancelTimer();
    cancelIdle();
    cancelTimer = deps.later(() => {
      cancelIdle = deps.idle(attempt);
    }, QUIET_MS);
  };
  const stop = () => {
    isStopped = true;
    cancelTimer();
    cancelIdle();
    for (const off of offs) {
      off();
    }
  };
  const offs = [
    deps.onChange(schedule),
    deps.onChatAtEnd(schedule),
    deps.onHidden(() => {
      cancelTimer();
      cancelIdle();
      attempt();
    }),
    deps.onWipe(stop),
  ];
  schedule();
  return stop;
}

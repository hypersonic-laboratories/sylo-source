/**
 * Whether the launch is one with nobody signed in, which wipes what the device kept of a person (the sealed cache, the shell's snapshot: core/cache/cache.ts
 * `closeCache({ wipe: true })`). A phone, or a web page with a device of its own, is signed in when it holds a credential. A browser under the switch holds none
 * (its login is the companion core's, read a moment after the page starts), so "no credential" there meant "signed out" at every load and wiped the snapshot
 * (the bar's order, the side chats' list) before the first frame: the web drew the build's defaults and jumped when the sync came in.
 */
/**
 * The wipes of what a phone keeps outside its store (the sealed cache, the bar's snapshot, an iPhone's notice keys, the app's log), held while
 * they may be another environment's (core/platform/environment-store.ts `leavesKept`): a launch with nobody signed in then wipes nothing, and
 * the first sign-in makes the wipe, before anything of the new session is adopted or kept. Where nothing is held, each goes as it always did.
 */
export interface HeldWipes {
  /** The launch's read ended. Whether the bar's snapshot is settled for the kept sign-in now (adopted, or deleted with none): false while held. */
  launched(launch: { readonly leaves: boolean; readonly credential: unknown }): boolean;
  /** A launch, or a sign-out, with nobody signed in; `isUnsure` where it wasn't the person who signed out (./kept.ts `hasLeft`). */
  signedOut(isUnsure: boolean): void;
  /** Someone signs in: called before the bar is adopted and the sign-in kept. */
  signedIn(): void;
}

export function heldWipes(does: { wipeCache(isUnsure: boolean): void; wipeNoticeKeys(): void; forgetLog(): void }): HeldWipes {
  let holds = false;
  return {
    launched: (launch) => {
      holds = launch.leaves && launch.credential === undefined;
      return !holds;
    },
    signedOut: (isUnsure) => {
      if (!holds) {
        does.wipeCache(isUnsure);
      }
    },
    signedIn: () => {
      if (holds) {
        holds = false;
        // the store may only not have said whose the state is: who signs in finds their own chats, and another's are wiped as theirs open
        does.wipeCache(true);
        does.wipeNoticeKeys();
        does.forgetLog();
      }
    },
  };
}

export function isSignedOutLaunch(launch: {
  /** What the device's kept sign-in read: undefined until the read has ended. */
  readonly loaded: { readonly credential: unknown } | undefined;
  /** This page logs in through a phone (a browser under the switch). */
  readonly isCompanion: boolean;
  /** The browser's own login, as the companion core reads it. */
  readonly companion: "loading" | "none" | "kept";
}): boolean {
  if (launch.loaded === undefined) {
    return false;
  }
  if (launch.isCompanion) {
    // still being read is not signed out
    return launch.companion === "none";
  }
  return launch.loaded.credential === undefined;
}

// The wipes SessionBridge makes of what a phone keeps outside its store (./launch-wipe.ts `heldWipes`): as they always went where the phone's
// state is this build's, and held until the first sign-in where it may be another environment's.
import { describe, expect, it } from "vitest";
import { heldWipes } from "./launch-wipe.ts";

const SESSION = { kind: "session" };

function wipes() {
  const done: string[] = [];
  const held = heldWipes({
    wipeCache: (isUnsure) => void done.push(isUnsure ? "cache, unsure" : "cache"),
    wipeNoticeKeys: () => void done.push("notice keys"),
    forgetLog: () => void done.push("log"),
  });
  return { held, done };
}

describe("a phone whose state is this build's", () => {
  it("wipes the cache at a launch with nobody signed in, and settles the bar's snapshot, as before", () => {
    const { held, done } = wipes();
    expect(held.launched({ leaves: false, credential: undefined })).toBe(true);
    held.signedOut(false);
    expect(done).toEqual(["cache"]);
  });

  it("says that it isn't known to be signed out when the store wouldn't say", () => {
    const { held, done } = wipes();
    held.launched({ leaves: false, credential: undefined });
    held.signedOut(true);
    expect(done).toEqual(["cache, unsure"]);
  });

  it("wipes nothing more at a sign-in, and the cache again at the sign-out after it", () => {
    const { held, done } = wipes();
    expect(held.launched({ leaves: false, credential: SESSION })).toBe(true);
    held.signedIn();
    expect(done).toEqual([]);
    held.signedOut(false);
    expect(done).toEqual(["cache"]);
  });
});

describe("a phone that holds another environment's state", () => {
  it("wipes nothing at a launch with nobody signed in, and leaves the bar's snapshot as it is", () => {
    const { held, done } = wipes();
    expect(held.launched({ leaves: true, credential: undefined })).toBe(false);
    held.signedOut(false);
    held.signedOut(false);
    expect(done).toEqual([]);
  });

  it("makes the wipe at the first sign-in, once: the cache, the notice keys and the log, not sure whose they were", () => {
    const { held, done } = wipes();
    held.launched({ leaves: true, credential: undefined });
    held.signedOut(false);
    held.signedIn();
    expect(done).toEqual(["cache, unsure", "notice keys", "log"]);
    held.signedIn();
    expect(done).toEqual(["cache, unsure", "notice keys", "log"]);
  });

  it("wipes the cache as ever at the sign-out after that sign-in: it is this environment's now", () => {
    const { held, done } = wipes();
    held.launched({ leaves: true, credential: undefined });
    held.signedIn();
    done.length = 0;
    held.signedOut(false);
    expect(done).toEqual(["cache"]);
  });

  it("holds nothing at a launch that found a sign-in of this environment's own", () => {
    const { held, done } = wipes();
    expect(held.launched({ leaves: true, credential: SESSION })).toBe(true);
    held.signedIn();
    expect(done).toEqual([]);
    held.signedOut(false);
    expect(done).toEqual(["cache"]);
  });
});

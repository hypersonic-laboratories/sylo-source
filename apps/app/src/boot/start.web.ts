// The web's entry: the first thing it does is start the stage that draws the kept chat (it needs none of the app), install the chunk loader, which brings the app's
// scripts in once the chat is drawn (or after HOLD_MS), and ask for the app's chunk (./app, everything index.ts used to read). Nothing below may import the app, React, react-native(-web), expo, zod, the router or @sylo/protocol/client:
// src/boot/entry-graph.guard.test.ts holds that, because every byte reached from here is on the page's critical path.
//
// Only a release build splits. The dev server serves one bundle, and Expo's hot-reload client (set up by the app) reads `document.currentScript`, which is null
// inside a chunk added later; Metro replaces `__DEV__` with a constant, so the dev branch is not in a release build at all.
import { installChunkLoader } from "./chunks.ts";
import { takeInviteFragment } from "./invite-fragment.ts";
import { hintLanguage } from "./language.ts";
import { paint } from "./paint/index.ts";

/** The longest the app's scripts wait for the kept chat to be drawn (the draw is a read and a decrypt, a few frames on a phone's core). */
const HOLD_MS = 300;

// an invite link's fragment (its secret) leaves the address before the router can read it, save it or write it back (./invite-fragment.ts)
takeInviteFragment(window);

if (__DEV__) {
  require("./app.ts");
  void paint();
} else {
  // the catalog of a Korean or Spanish reader is asked for now, beside the app (./language.ts)
  hintLanguage();
  // the app's scripts come in once the kept chat is on the screen, or after HOLD_MS; the downloads (preloads) run meanwhile
  const capped = new Promise<void>((resolve) => setTimeout(resolve, HOLD_MS));
  installChunkLoader(document, globalThis as unknown as Record<string, unknown>, Promise.race([paint(), capped]));
  void import("./app.ts");
}

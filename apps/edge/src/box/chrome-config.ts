// The settings a paired Chrome extension takes from the edge with its admission, so changing one ships from here and needs no new store version
// (packages/protocol box/chrome-config.ts says what a config can hold; the extension's remote-config.ts says how far it is believed). Edit a value here
// and deploy: every connected Chrome has it the next time its link is admitted.
//
// Data only. A tab limit here can only lower the extension's own, which are the values below. The extension decides alone which addresses it visits,
// which keys it sends, the pairing and the proof; none of that can be set from here.
import type { ChromeConfig } from "@sylo/protocol/box/chrome-config";

/** A new object each time: a module here is shared by every Durable Object in the isolate, and holds no state of its own. */
export function chromeConfig(): ChromeConfig {
  return {
    tabs: { max: 10, opensPerMinute: 20, idleCloseMs: 20 * 60_000 },
    group: { title: "Sylo", color: "blue" },
    debugger: { idleDetachMs: 6000, wakeStepMs: 5000, loadHoldMs: 30_000, commandTimeoutMs: 10_000 },
    view: { quality: 60, maxEdge: 1024, frameGapMs: 50 },
    // To reword a popup line, add `copy: { "<key>": "<words>" }` (COPY_KEYS in the protocol package); a line not named is the extension's own.
  };
}

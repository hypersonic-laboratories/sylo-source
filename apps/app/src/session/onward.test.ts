// A returning person on a slow connection was shown the new person's walk: the page that goes on decided "no Sylo yet" 600 ms after the
// connection opened, before the first sync brought the Sylo's profile (the onboarding audit, 2026-11-25). It now waits for the sync to be over.

import { describe, expect, it } from "vitest";
import { readFileSync } from "../ui/headlessChrome";

const source = readFileSync(new URL("./onward.ts", import.meta.url), "utf8");

describe("useOnward's wait for a held Sylo", () => {
  it("goes on once the first sync is over, not when the connection merely opens", () => {
    // the page's hook imports the router, so the source is read (as the other guards do)
    const wait = Number(/SYNCED_WAIT_MS = ([\d_]+)/.exec(source)?.[1]?.replace(/_/g, ""));
    const cap = Number(/SYNC_CAP_MS = ([\d_]+)/.exec(source)?.[1]?.replace(/_/g, ""));
    expect(wait).toBeLessThan(1000);
    expect(cap).toBeGreaterThanOrEqual(10_000);
    expect(source).toMatch(/return snapshot\?\.isSynced === true;/);
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/getSnapshot\(\)\.isOpen/);
    expect(code).toMatch(/syncedOnce\(chat\?\.getSnapshot\(\)\)/);
  });
});

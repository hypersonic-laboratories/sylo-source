/**
 * A browser signed in as a companion reads no device list (the page's `unavailable` state), and is exactly the one that sets up its own key page, so that state draws the same
 * "this computer" row the list does: otherwise joining as a web device is reachable only from a chat card.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "../../ui/headlessChrome.ts";

describe("the Devices page's unavailable state", () => {
  it("draws this computer's key row, which shows only where the browser can offer or has one", () => {
    const screen = readFileSync(new URL("./DevicesScreen.tsx", import.meta.url), "utf8");
    const unavailable = screen.slice(screen.indexOf('case "unavailable":'), screen.indexOf('case "removed":'));
    expect(unavailable).toContain("<ThisComputerKey />");
    // and no way to add a device: neither the header's "+" nor the Add a device row is given there (a companion can't add one)
    expect(unavailable).toContain("<AddGroup canAdd={false} />");
    expect(unavailable).toContain("<SettingsPage title={ITEM_WORDS.title}>");
  });
});

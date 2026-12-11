import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";
import * as waiting from "./browser/live/waiting";
import * as note from "./cards/browser/handoff-note";
import * as vault from "./cards/browser/vault-step";
import * as openAsks from "./open-asks";

// (one line is the exception: when your Sylo says no full device is connected, the web app says to open Sylo on the phone or Mac, which is the only way the step is finished)
const PHRASE = /on your phone to finish|Open Sylo on your phone(?! or Mac to sign in\.)|Finish it on your phone/i;

// every file that words a Vault step for a browser's web login
const FILES = [
  "./cards/browser/handoff-note.ts",
  "./cards/browser/vault-step.ts",
  "./cards/browser/HandoffCard.tsx",
  "./browser/live/waiting.ts",
  "./browser/takeover/header.ts",
  "./browser/takeover/TakeoverScreen.tsx",
  "./browser/LiveBrowserScreen.tsx",
  "./open-asks.ts",
];

describe("the chat's words for a Vault step", () => {
  it("exports no string that sends the person to the phone to finish it", () => {
    for (const mod of [note, vault, waiting, openAsks]) {
      for (const value of Object.values(mod)) {
        if (typeof value === "string") expect(value).not.toMatch(PHRASE);
      }
    }
  });

  it("has no such sentence in any file that words one", () => {
    for (const file of FILES) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toMatch(PHRASE);
    }
  });
});

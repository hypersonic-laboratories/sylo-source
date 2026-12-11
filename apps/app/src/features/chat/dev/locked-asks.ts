/**
 * Dev states for the two Locked cards (/chat?state=locked-…): the designed card on requests shaped as your Sylo's real ones, from a pretend chat put in the live
 * one's place, over the sample Locked (its check passes). The browser's is the same card to read, on a sample world that is a browser.
 *
 *   locked-open (Let your Sylo look in Locked?) · locked-put (Move into Locked?, one file) · locked-put-many (nine items) · locked-web (read only, a browser)
 */
import { setLockedWorld } from "../../library/locked/locked-store";
import { sampleWorld } from "../../library/locked/sample-world";
import { setStandInLockedAsksChat } from "../locked-asks/source";
import type { DevContext, DevStates, LabRoute } from "./types";

type Heard = (event: unknown) => void;

/** A chat that tells the dock one Files event, a moment after it is up. */
function pretend(event: unknown) {
  const listeners = new Set<Heard>();
  const chat = { onFiles: (listener: Heard) => (listeners.add(listener), () => listeners.delete(listener)) };
  setStandInLockedAsksChat(chat as never);
  setTimeout(() => {
    for (const listener of listeners) listener(event);
  }, 400);
}

const ITEM = (id: string, name: string) => ({ id: `f${id.padEnd(21, "x")}`, name });
const MANY = [
  "Passport scan.pdf",
  "Lease 2026.pdf",
  "Birth certificate.pdf",
  "T4 2025.pdf",
  "Insurance card.jpg",
  "Will draft.docx",
  "Vaccine record.pdf",
  "Tax return 2024.pdf",
  "Bank letter.pdf",
];

const OPEN = {
  kind: "lock_open_request",
  request: "devopen1",
  said: "Can you check my passport scan and tell me when it expires?",
} as const;

export const DEV: DevStates = {
  "locked-open": (_ctx: DevContext) => {
    setLockedWorld(sampleWorld({ platform: "phone" }));
    pretend(OPEN);
  },
  "locked-put": (_ctx: DevContext) => {
    setLockedWorld(sampleWorld({ platform: "desktop" }));
    pretend({ kind: "lock_put_request", request: "devput1", items: [ITEM("1", "Passport scan.pdf")] });
  },
  "locked-put-many": (_ctx: DevContext) => {
    setLockedWorld(sampleWorld({ platform: "phone" }));
    pretend({ kind: "lock_put_request", request: "devput2", items: MANY.map((name, i) => ITEM(String(i), name)) });
  },
  "locked-web": (_ctx: DevContext) => {
    setLockedWorld(sampleWorld({ platform: "web", check: false, password: "a thing only I would say" }));
    pretend(OPEN);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=locked-open", label: "Locked card · Let your Sylo look in Locked?" },
  { href: "/chat?state=locked-put", label: "Locked card · Move into Locked? (one file)" },
  { href: "/chat?state=locked-put-many", label: "Locked card · Move into Locked? (nine items)" },
  { href: "/chat?state=locked-web", label: "Locked card · in a browser, to read" },
];

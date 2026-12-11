/**
 * Dev state for the header pill's whole cycle (/chat?autoplay=status-cycle): idle, then a plain turn that goes working, "Writing…" and
 * "Done", then idle again; the same once more 28 s later. Rest is the pill as the name's one line; a status only while Sylo works.
 */
import type { DevStates, LabRoute } from "./types";

const FIRST_MS = 12_000;
const AGAIN_MS = 28_000;

export const DEV: DevStates = {
  "autoplay-status-cycle": (ctx) => {
    setTimeout(() => ctx.send("Hello, what can you do?"), FIRST_MS / ctx.pace);
    setTimeout(() => ctx.send("And what about next week?"), (FIRST_MS + AGAIN_MS) / ctx.pace);
  },
};

export const LAB: LabRoute[] = [{ href: "/chat?autoplay=status-cycle", label: "header pill · idle, working, idle (twice)" }];

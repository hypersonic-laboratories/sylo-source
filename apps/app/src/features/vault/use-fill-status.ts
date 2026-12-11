import type { FillChat } from "./fill-status";

/** Only the web build answers a browser that drives it (./use-fill-status.web.ts); a phone build has no page to ask. */
export function useFillStatus(_chat: FillChat | undefined): void {}

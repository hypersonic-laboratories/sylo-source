/**
 * Whether IconSegments' chosen pill can be slid (./segments-slide.ts), on the web: in the desktop app on a Mac, with the pointer, as the Mac's own
 * segmented controls are. A browser tab and the Windows and Linux windows tap.
 */
import { DESKTOP } from "@/nav/desktop";

export const SEGMENTS_SLIDE: boolean = DESKTOP && typeof navigator !== "undefined" && /Mac/.test(navigator.userAgent);

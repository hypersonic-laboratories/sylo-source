// The icons of Settings' pages that list other pages (Legal info, Data controls, Help): the same one-glyph-per-row rule as the root's (every row that
// goes somewhere has a plate with its icon). The names are in the web build's icon subset (apps/app/assets/fonts/material-symbols-glyphs.json).
import type { Glyph } from "./parts";

export const PRIVACY: Glyph = { ios: "lock", android: "lock", web: "lock" };
export const TERMS: Glyph = { ios: "doc.plaintext", android: "article", web: "article" };
export const AI_DATA: Glyph = { ios: "checkmark.shield", android: "shield", web: "shield" };
export const ABOUT: Glyph = { ios: "info.circle", android: "info", web: "info" };
export const DELETE: Glyph = { ios: "trash", android: "delete", web: "delete" };
export const ACTIVITY: Glyph = { ios: "clock.arrow.circlepath", android: "history", web: "history" };
export const IMPORT: Glyph = { ios: "square.and.arrow.down", android: "download", web: "download" };
export const KEEPING: Glyph = { ios: "note.text", android: "edit_note", web: "edit_note" };
/** Settings › Privacy: what other people can and can't do with you (features/people). */
export const PEOPLE_PRIVACY: Glyph = { ios: "hand.raised", android: "front_hand", web: "front_hand" };
export const FORGET: Glyph = { ios: "trash", android: "delete_forever", web: "delete_forever" };

// Devices' entries: the icon a phone, computer or browser shows beside its name. A system or browser that no symbol set draws is drawn in code in the
// same line weight (DeviceMark.tsx); these are the ones the sets have.
export const DEVICE_IPHONE: Glyph = { ios: "iphone", android: "phone_iphone", web: "phone_iphone" };
export const DEVICE_IPAD: Glyph = { ios: "ipad", android: "tablet_mac", web: "tablet_mac" };
export const DEVICE_MAC: Glyph = { ios: "laptopcomputer", android: "laptop_mac", web: "laptop_mac" };
export const DEVICE_COMPUTER: Glyph = { ios: "desktopcomputer", android: "computer", web: "computer" };
export const DEVICE_BROWSER: Glyph = { ios: "globe", android: "language", web: "language" };
export const DEVICE_TERMINAL: Glyph = { ios: "terminal", android: "terminal", web: "terminal" };
export const DEVICE_SAFARI: Glyph = { ios: "safari", android: "explore", web: "explore" };
export const DEVICE_EXTENSION: Glyph = { ios: "puzzlepiece.extension", android: "extension", web: "extension" };

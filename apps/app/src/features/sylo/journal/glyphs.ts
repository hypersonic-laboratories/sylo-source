/** Each kind's glyph: SF Symbols on iOS, Material Symbols on Android and the web, outline, in the row's 40 pt tile. */
import type { SymbolViewProps } from "expo-symbols";

import type { JournalKind } from "./types";

const g = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

export const GLYPHS: Record<JournalKind, SymbolViewProps["name"]> = {
  "memory.recalled": g("text.magnifyingglass", "manage_search"),
  "memory.missed": g("magnifyingglass", "search_off"),
  "memory.added": g("note.text.badge.plus", "note_add"),
  "memory.edited": g("square.and.pencil", "edit_note"),
  "memory.deleted": g("trash", "delete"),
  "task.created": g("plus.circle", "add_circle"),
  "task.started": g("play.circle", "play_circle"),
  "task.finished": g("checkmark.circle", "check_circle"),
  "task.failed": g("exclamationmark.circle", "error"),
  "task.stopped": g("stop.circle", "stop_circle"),
  "task.completed": g("checkmark.circle.fill", "task_alt"),
  "routine.fired": g("clock.arrow.circlepath", "update"),
  "routine.skipped": g("pause.circle", "pause_circle"),
  "connector.connected": g("link", "link"),
  "connector.disconnected": g("minus.circle", "link_off"),
  "connector.sent": g("paperplane", "send"),
  "connector.event": g("calendar.badge.plus", "calendar_add_on"),
  "connector.purchase": g("cart", "shopping_cart"),
  "connector.deleted": g("xmark.bin", "delete_forever"),
  "connector.shared": g("square.and.arrow.up", "ios_share"),
  "approval.given": g("checkmark.shield", "verified_user"),
  "approval.declined": g("xmark.shield", "gpp_bad"),
  "approval.expired": g("hourglass", "hourglass_empty"),
};

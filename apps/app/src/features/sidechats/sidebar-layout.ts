/**
 * How the sidebar's section headers and chat rows lay out, as plain style objects (no React Native, so the layout guard draws these very objects in a
 * real browser: ./sidebar-layout.render.test.ts). Three rules, each from a measured defect of the main-chat split:
 *
 * - A section header keeps one height whether or not it has a button at its end. The archive button (36) made "Side chats" grow 14 pt the moment the
 *   first chat was archived, and the whole list jumped. The header is as tall as its button always, and the button's slot is always drawn.
 * - A row's marks (a reply waits, an approval waits, pinned) share one column at the row's end, the same x on every row: the main chat's, a side chat's,
 *   whatever the platform. One mark at a time (a waiting reply outranks the pin), centred in the column.
 * - A name gives up room only for what is drawn: for its mark when it has one, for the web's ⋯ only while it shows (hover, keyboard focus, its menu
 *   open). On a touch screen nothing is reserved for a ⋯ that is never there.
 */

/** The row's own inset from its edge, both sides. */
export const ROW_INSET = 12;
/** The marks column: wide enough for the pin, and the dot centred in it. */
export const MARK_COL = 16;
/** The room between a name and the marks column. */
export const MARK_GAP = 14;
/** The ⋯'s width (28), its inset from the row's end (8), and a gap of 8 before it. */
export const MORE_ROOM = 44;
/** A section header's button slot: the archive button, the pencil. */
export const SLOT = 36;
/** A section header's height: constant, whatever its end holds (a floor, so a label at the largest text sizes still has room). */
export const SECTION_H = 50;

/** The ⋯'s own inset from the row's end when the row has no act at its end. */
export const MORE_INSET = 8;
/** The room between the ⋯ and an act (Remote's Unarchive) at the row's end. */
export const MORE_BESIDE = 4;

/** How far from the row's end the ⋯ sits: past the act at the row's end, when the row has one (`endWidth`, 0 for none), so the two never lie over each other. */
export function moreEnd(endWidth: number): number {
  return endWidth > 0 ? ROW_INSET + endWidth + MORE_BESIDE : MORE_INSET;
}

/** What a name's row keeps free at its end (the padding after the name), by what the row draws there. */
export function roomAtEnd(o: { mark: boolean; moreShown: boolean }): number {
  if (o.moreShown) return MORE_ROOM;
  return o.mark ? ROW_INSET + MARK_COL + MARK_GAP : ROW_INSET;
}

export const sidebarLayout = {
  /** A section header: its name at the start, a slot for a button at the end; one height. */
  section: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingStart: ROW_INSET,
    paddingEnd: ROW_INSET,
    paddingTop: 12,
    minHeight: SECTION_H,
  },
  /** The button's slot: the button's own size, centred over the marks column below it (the icon sits where a dot would). */
  sectionEnd: { width: SLOT, height: SLOT, marginEnd: -(SLOT - MARK_COL) / 2, alignItems: "center", justifyContent: "center" },
  /** A chat row's face. */
  row: { flexDirection: "row", alignItems: "center", paddingStart: ROW_INSET, paddingEnd: ROW_INSET, minHeight: 44 },
  /** The marks column, over the row's end: it never moves with the name's room. */
  marks: { position: "absolute", top: 0, bottom: 0, end: ROW_INSET, width: MARK_COL, alignItems: "center", justifyContent: "center" },
} as const;

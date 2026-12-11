// Chat's column as arithmetic (computed, never measured, so what sizes itself to it is right on its first frame). Apart from the hook that
// reads the window (useChatColumn.ts), so it's tested without the app.
import { layout } from "../../design/tokens";

/**
 * The widest the transcript column goes in a page `pageW` wide, by the page frame's rule (nav/frame.ts):
 *  - off the desktop shell (iOS, Android, the phone-width web: a phone, a foldable's inner screen, a tablet, at any width): the page less its two gutters, the
 *    same 16 every other tab keeps, and nothing caps it;
 *  - on the desktop shell (`shellGeometry(...).sidebar`: the web beside its sidebar, the desktop app): `layout.chatWide` (792), centred.
 * What decides is the shell and never the width alone: a width-only rule centred a reading column on a foldable and pulled the header and composer in from the
 * edges the other tabs stand on.
 */
export function chatMax(pageW: number, shell: boolean): number {
  const room = Math.max(0, pageW - layout.gutter.compact * 2);
  return shell ? Math.min(room, layout.chatWide) : room;
}

/**
 * The transcript column's width in a page `pageW` wide: the page less its gutters, up to the column's widest (`chatMax`). The page, not the window:
 * a sidebar or Your Sylo's panel beside it takes its share, and what was sized to the window ran under them.
 */
export function chatColumn(pageW: number, shell: boolean): number {
  return Math.min(Math.max(0, pageW - layout.gutter.compact * 2), chatMax(pageW, shell));
}

/** The composer dock's widest for a column of `max`: the column and its two gutters. */
export function dockMax(max: number): number {
  return max + layout.gutter.compact * 2;
}

/**
 * How far the column's own edges stand in from the page's: the one value the header's buttons, the bubbles and the composer's capsule all take, so the ≡ button's
 * left edge is the bubbles' and the capsule's, and the last button's right edge is the capsule's, at every width. On a page the column fills it is the gutter; on a
 * wider one (the desktop shell, capped) the centred column's side room. Off the shell it is the page's gutter at every width, as on every other tab.
 */
export function columnEdge(pageW: number, shell: boolean): number {
  return Math.max(0, (pageW - chatColumn(pageW, shell)) / 2);
}

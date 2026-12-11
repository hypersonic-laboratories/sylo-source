/**
 * How the call screen fits the room it is given. One rule, stated once: the room is the window less the safe areas and the keyboard; the dock
 * (the notices, the cue line and the box for your words with Send) is pinned at the foot of it and never gives way; everything above gives way in
 * one order, each part down to its own floor before the next is touched (fitCallScreen):
 *
 *   the stage (fitStage: the small note, the rings, its size, the avatar, the status line) · the demo line · the caption (whole lines, newest
 *   words, then gone) · the link between the views · the transcript · the question and its replies (down to one line, then scrolled) · the header ·
 *   the question (down to nothing: only its head row and the dock are left).
 *
 *   const fit = fitCallScreen(room, measured);   // what each part is given, in points
 *   const stage = fitStage(room, 176, { rings: true, status: true, placed: true });   // { size, status, placed, pad }
 */

/** The status line under the avatar (margin and one line of text), the small note under it, and the least gap above and below. */
export const STATUS_H = 36;
export const PLACED_H = 22;
export const PAD_MIN = 8;
export const PAD_MAX = 20;
/** Smaller than this the avatar is no longer your Sylo, just a speck: it goes. */
export const AVATAR_MIN = 48;
/** A good size for it: below this a larger avatar is worth more than its rings or the small note. */
export const AVATAR_GOOD = 96;
/** The avatar's rings are drawn in a box this many times its size. */
const RINGS = 1.5;

export type StageParts = { readonly rings: boolean; readonly status: boolean; readonly placed: boolean };
export type StageFit = { readonly size: number; readonly rings: boolean; readonly status: boolean; readonly placed: boolean; readonly pad: number };

/** The height the stage wants when there is room for all of it. */
export function stageWant(size: number, parts: StageParts): number {
  return PAD_MAX * 2 + Math.ceil(size * (parts.rings ? RINGS : 1)) + (parts.status ? STATUS_H : 0) + (parts.placed ? PLACED_H : 0);
}

/**
 * What of the stage fits in `room` points of height, the avatar as large as `want` and no larger. In a short window it gives up, in turn, the small
 * note, the room for the rings, a smaller avatar, the avatar itself and the status line. Whatever is kept always fits.
 */
export function fitStage(room: number, want: number, parts: StageParts): StageFit {
  const tries: { rings: boolean; placed: boolean }[] = [];
  for (const rings of parts.rings ? [true, false] : [false]) for (const placed of parts.placed ? [true, false] : [false]) tries.push({ rings, placed });
  const fits = tries.map(({ rings, placed }) => {
    const chrome = PAD_MIN * 2 + (parts.status ? STATUS_H : 0) + (placed ? PLACED_H : 0);
    const size = Math.min(want, Math.floor((room - chrome) / (rings ? RINGS : 1)));
    const spare = room - chrome - Math.ceil(size * (rings ? RINGS : 1));
    return { size, rings, status: parts.status, placed, pad: PAD_MIN + Math.max(0, Math.min(PAD_MAX - PAD_MIN, Math.floor(spare / 2))) };
  });
  // the first that keeps your Sylo at a good size; failing that, the largest that keeps it at all
  const good = fits.find((f) => f.size >= Math.min(want, AVATAR_GOOD));
  if (good) return good;
  const best = fits.filter((f) => f.size >= AVATAR_MIN).sort((a, b) => b.size - a.size)[0];
  if (best) return best;
  // no room for the avatar: the status line alone if it fits, else nothing
  // (the status line alone is drawn between its two pads, so it is kept only from the room those take)
  return { size: 0, rings: false, status: parts.status && room >= PAD_MIN * 2 + STATUS_H, placed: false, pad: PAD_MIN };
}

/** The bottom pad of the screen's column: the keyboard and a gap above it, else the safe area and a margin. The keyboard already covers the navigation bar. */
export function bottomPad({ keyboard, insets }: { keyboard: number; insets: { bottom: number } }): number {
  return keyboard > 0 ? keyboard + 8 : insets.bottom + 12;
}

/** The most lines of the caption that are shown. */
export const CAPTION_LINES = 5;

/** What the screen measured of its own parts (points): none is a constant, each is read from the part as drawn, at the text size in force. */
export type CallMeasured = {
  /** The header and its rule, as drawn in full. */
  readonly header: number;
  /** The dock's own height: the notices, the cue line and the controls (or, when ended, the actions), without the pad under it. */
  readonly dock: number;
  /** The avatar size wanted and what of the stage is wanted. */
  readonly stage: { readonly size: number; readonly parts: StageParts };
  /** The demo line (sample builds), 0 when there is none. */
  readonly demo: number;
  /** The caption: the speaker with its gap, one line of the text, and how many lines the text takes in full (0 when there is no caption). */
  readonly caption: { readonly fixed: number; readonly line: number; readonly lines: number };
  /** The link between the live view and the whole conversation, 0 when there is none. */
  readonly link: number;
  /** What the transcript wants before the parts above it give way, 0 when it is not on screen. */
  readonly transcript: number;
  /** The question: its panel as drawn less the room for the question and replies (the panel's padding and its head row, which never shrink), the head row, the question and replies as drawn in full, and one line of the question. */
  readonly ask: { readonly fixed: number; readonly head: number; readonly body: number; readonly line: number } | null;
};

export type CallFit = {
  /** Whether the header is drawn. */
  readonly header: boolean;
  readonly stage: StageFit & { readonly height: number };
  readonly demo: boolean;
  /** The caption's height: the speaker and `lines` whole lines of the newest words, or 0. */
  readonly caption: { readonly height: number; readonly lines: number };
  readonly link: boolean;
  /** The least the transcript keeps (it takes what is left, as the caption's room does). */
  readonly transcript: number;
  /**
   * The room for the question and its replies. The panel's head row is kept whole with the dock, or the whole panel is not drawn (`shown` false, still
   * measured): a head cut through the middle of its line is never left on screen, which only happens with under the dock and the head's room.
   */
  readonly ask: { readonly body: number; readonly shown: boolean } | null;
  /** The dock: always its full height. */
  readonly dock: number;
};

/**
 * What of the screen fits `room` points of height (the window less the safe areas and the keyboard, with the dock's pad). The dock is taken first and
 * never shortened. What is above it gives way, in order, only as far as its own floor before the next part is touched: so the question being answered is
 * the last thing to shrink, and its head row never does. Whole lines only for the caption: no glyph is ever cut.
 */
export function fitCallScreen(room: number, m: CallMeasured): CallFit {
  const ask = m.ask;
  const captionWant = m.caption.lines > 0 ? m.caption.fixed + Math.min(m.caption.lines, CAPTION_LINES) * m.caption.line : 0;
  const stageWanted = stageWant(m.stage.size, m.stage.parts);
  let deficit = m.header + stageWanted + m.demo + captionWant + m.link + m.transcript + (ask ? ask.fixed + ask.body : 0) + m.dock - room;
  /** Takes up to `deficit` from a part that can go down to `floor`; returns what is left of it. */
  const take = (have: number, floor: number) => {
    if (deficit <= 0) return have;
    const give = Math.min(deficit, Math.max(0, have - floor));
    deficit -= give;
    return have - give;
  };

  // 1. the stage, through fitStage; kept only if it keeps anything
  let stageHeight = stageWanted;
  if (deficit > 0) {
    const allowed = Math.max(0, stageWanted - deficit);
    const kept = fitStage(allowed, m.stage.size, m.stage.parts);
    if (kept.size > 0 || kept.status) {
      deficit -= stageWanted - allowed;
      stageHeight = allowed;
    } else {
      deficit -= stageWanted;
      stageHeight = 0;
    }
  }
  const stage = fitStage(stageHeight, m.stage.size, m.stage.parts);
  /** A part that is drawn whole or not at all (a line of text is never cut): gone as soon as any is wanted of it. */
  const whole = (have: number) => {
    if (have <= 0) return false;
    if (deficit <= 0) return true;
    deficit -= have;
    return false;
  };
  // 2. the demo line
  const demo = whole(m.demo);
  // 3. the caption: whole lines, newest words, down to one and the speaker, then gone
  let caption = captionWant;
  if (deficit > 0 && captionWant > 0) {
    const lines = Math.floor((captionWant - deficit - m.caption.fixed) / m.caption.line);
    caption = lines >= 1 ? m.caption.fixed + lines * m.caption.line : 0;
    deficit -= captionWant - caption;
  }
  // 4. the link between the views
  const link = whole(m.link);
  // 5. the transcript
  const transcript = take(m.transcript, 0);
  // 6. the question, down to one line of it
  let body = ask?.body ?? 0;
  if (ask) body = take(body, Math.min(ask.body, ask.line));
  // 7. the header
  const header = whole(m.header);
  // the question's last line goes too, before anything of the dock or its head row does
  if (ask) body = take(body, 0);
  // what is still over is the question's head row: it cannot be drawn whole above the dock, so none of the panel is
  const shown = !ask || deficit <= 0;
  return {
    header,
    stage: { ...stage, height: stageHeight },
    demo,
    caption: { height: caption, lines: caption > 0 ? Math.round((caption - m.caption.fixed) / m.caption.line) : 0 },
    link,
    transcript,
    ask: ask ? { body: shown ? body : 0, shown } : null,
    dock: m.dock,
  };
}

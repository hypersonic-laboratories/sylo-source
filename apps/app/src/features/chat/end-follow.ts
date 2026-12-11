/**
 * The one mover of the thread while a message is being sent (./useEndFollower.ts on a phone, ./useEndFollower.web.ts in a browser).
 *
 * Why one: the thread's place on screen used to have several writers (a press-time prediction, a swap, the composer's collapse, the follow, the dots'
 * settle, the list's own retarget), each from its own snapshot on its own frame, and where they disagreed the thread moved in two steps. Here the
 * list's offset is a spring toward the end it can reach NOW. The row you sent, the typing dots (in the same commit or half a second later), the
 * composer collapsing and a reply's first lines are all changes of that target, never separate moves: the spring is retargeted with its position
 * and its velocity kept, so nothing steps.
 *
 * This file is the pure part: the spring, the target, the window rules and the row's rise. It runs on the UI thread (worklets) and in tests.
 */

/** The spring's rate for a send at the end of the thread (1/s): critically damped, so it settles in about a quarter of a second (`duration.fast`). */
export const SEND_OMEGA = 22;
/** The rate for a send from further up: a long way to within a pixel of the end in about 0.5 s, whatever the distance (99% of it in 0.4 s). */
export const AWAY_OMEGA = 17;
/** Closer than this (pt) to its target and slower than ENOUGH_SLOW, the spring has arrived. */
export const ARRIVED_PT = 0.35;
export const ENOUGH_SLOW = 6;
/** After the spring has arrived, the send's window stays open this long (ms) for a row that comes with the message (the typing dots) to retarget it. */
export const WINDOW_QUIET_MS = 160;
/** The longest a send's window stays open (ms): a list that never settles hands back to the plain follow. */
export const WINDOW_MAX_MS = 1800;

/**
 * The pin: one latch, kept on the UI thread (./useEndFollower.ts usePinLatch), that says whether the thread follows its end. Every mover of the thread (the
 * follower's spring, the plain follow of a growing reply, the close check's placing) reads it on the UI thread in the frame it would move, so a finger that
 * has landed is never moved under, whatever the JS thread is doing.
 *
 * Why a latch and not flags: the flags this replaced (`away`, `dragging`, a fling) were set by the JS thread when the drag's events reached it, and decided
 * where the drag came to rest. While a reply streamed the JS thread was the busiest thing on the phone, so the drag reached it late, and in the meantime every
 * word's follow (and Legend List's own retries of a scroll to the end, five within half a second of each) put the list back at its end, under the finger.
 * The drag then ended near the end, which counted as "pinned", and the follow carried on: a swipe up mid-reply was undone each time (owner-chips-7, (c) 5/5).
 *
 * - Any drag that starts breaks it, at once (`begin`), and stops the spring where it is.
 * - Only coming back to the end re-pins it: a drag let go (`end`, no fling) or a scroll come to rest (`momentum`) within RETURN_PT of the end.
 *   Sending, and the jump-to-latest circle, re-pin it too (they take you to the end on purpose).
 * - A momentum end above the end unpins only after a fling of yours (iOS reports the list's own animated scrolls as momentum ends too).
 * - A scroll up that is not a drag (a wheel, a trackpad, a key, the status bar, a screen reader) breaks it too, from the scroll events (`scrollStep`, below).
 *   One state, so a reader who scrolled up, however they did it, is not taken down by a message, the rest, a page load or the keyboard.
 */
export const RETURN_PT = 32;
/** A drag let go faster than this (pt/ms, the scroll view's own velocity) flings on, and the pin is decided where the fling comes to rest. */
export const FLING_V = 0.05;
export type PinState = { pinned: boolean; touch: 0 | 1 | 2 };
export function latchStep(kind: "begin" | "end" | "momentum", s: PinState, i: { gap: number; velocity: number }): PinState {
  "worklet";
  if (kind === "begin") return { pinned: false, touch: 1 };
  if (kind === "end") {
    if (Math.abs(i.velocity) > FLING_V) return { pinned: false, touch: 2 };
    return { pinned: i.gap <= RETURN_PT, touch: 0 };
  }
  // a scroll come to rest at the end is back at the end, whoever moved it (Android reports a release with no speed and then flings on, so the fling's
  // rest is where a drag back down to the end is known); one at rest above it unpins only when it was your fling
  // a finger that has landed again owns it until it lets go
  if (s.touch === 1) return s;
  if (i.gap <= RETURN_PT) return { pinned: true, touch: 0 };
  if (s.touch !== 2) return s;
  return { pinned: false, touch: 0 };
}
/** How far the end is below what shows (pt), from a scroll event: `pad` is room under the content the event leaves out (Android: the keyboard's padding). */
export function gapAtEvent(
  e: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number }; contentInset?: { bottom?: number } },
  pad: number,
): number {
  "worklet";
  const g = e.contentSize.height + (e.contentInset?.bottom ?? 0) + pad - e.layoutMeasurement.height - e.contentOffset.y;
  return g > 0 ? g : 0;
}

/**
 * A window does not close on time alone. Its timers (quiet after the spring arrives, WINDOW_MAX_MS) run on the JS thread, the spring on the UI thread,
 * and a row that changes the end late in the window (quick replies whose call answered fast) can outrun both: on a busy emulator the end moved by
 * 130 pt as the window ran out, the new aim reached the UI thread together with the window's close, and the reply and its quick replies stayed under
 * the composer for good. So a window that would close first reads the last row's foot on screen against the composer (`below`, pt;
 * positive: under it) and, unless you have taken the list (the pin is off), brings what is missing: once on the spring, the window kept open
 * with the spring's speed kept; if a window so extended still ends short, the list is placed there in one move. Nothing ever ends under the composer.
 */
export const CLEAR_SLOP = 4;
export type CloseStep = "close" | "glide" | "place";
export function atClose({ below, taken, extended }: { below: number; taken: boolean; extended: boolean }): CloseStep {
  if (taken || !(below > CLEAR_SLOP)) return "close";
  return extended ? "place" : "glide";
}
/**
 * The list at rest. Every mover above is edge-triggered: it acts on an event (a row's size, a window closing, the keyboard's end) and stops when its own
 * reading says close enough, so a row that settles a few points after its last event (a reply that shrank 4 pt as its typing dots became words, a window
 * that closed 3.8 pt short because `CLEAR_SLOP` forgave it) left the list short of its end with nothing to bring it in, and the last row cut at the composer.
 * This is the level: a thread the reader follows (the pin is on) that has been quiet for REST_QUIET_MS, and is not at the end its own scroll reports, is
 * taken there, whatever moved it off. The decision is pure; the component supplies the readings.
 */
export const REST_QUIET_MS = 160;
/** A gap (pt) under this is the end (rounding, a hairline of clamp). */
export const REST_SLOP = 0.5;
/** The most times in a row the rest brings the list in without it arriving (a mover that refuses it: stop rather than push for ever). */
export const REST_TRIES = 3;
/**
 * The reader's scroll up, one more way the pin hears of it. The pin (above) is the one state that says whether the thread follows its end; a drag breaks it on
 * the UI thread, and this breaks it for every scroll up that comes with no drag: a wheel notch, a trackpad, the keyboard, the status bar's tap, a screen
 * reader's scroll action, a mouse. None of them sends the drag events the latch listens to, and the pin used to stay on for them: the next message, the rest,
 * the keyboard and a page of earlier messages then each took the list back to the end under a reader who had scrolled up.
 *
 * The person's scroll always wins, and the app's own moves cannot outrank it because they are ONE mover: every programmatic scroll of the thread goes through
 * the follower (the spring, the plain follow, the screen's and the keyboard's scrolls to the end: ./Transcript.tsx `scrollToEnd` of its handle), which reads
 * the pin on the UI thread in the frame it moves. Nothing the app asked for earlier can land after the pin breaks, and so the pin is back only when the
 * PERSON'S offset rose into the end (below), never because the list happens to be at the end.
 *
 * The app's own writes cannot outrank the person's because of ONE record, not a clock (`AppWrites`, below): a counter of the person's intent that goes up on every
 * break of the pin, and for every write the app makes (the spring's frame, the plain follow, the keyboard's ride, a reveal, the restore of a late write) the intent
 * it was issued under and where it was aimed. An event that lands on the aim of a write is that write landing, never a reader's scroll: it is no step and no rise. When
 * the write is of an OLDER intent than the pin's now (it was issued before the person broke the pin and landed after: a Fabric view command takes a frame or three, a
 * wheel notch takes effect at once) it is an echo: it never re-pins, and the latch writes the person's offset back over it, so the person wins on screen and not only
 * in the pin. This runs in the scroll view's own event handler on the UI thread (./useEndFollower.ts usePinLatch), in the frame of the scroll, so it is ahead of any
 * move the JS thread had queued, and no scroll event is lost to the coalescing of events that the JS thread suffers.
 *
 * The signature of a reader is a STEP: the offset FALLS while the end moves FURTHER away. The falls of steps add up (`fall`) while they come within
 * FALL_WINDOW_MS of each other, and the pin breaks when they add up to more than REST_AWAY: a scroll of any speed counts (3 pt an event adds up to the same
 * as one jump), and so does one the spring overwrites each frame (the spring's own events raise the offset between the steps, and the sum does not care).
 * Nothing but a person makes a step:
 * - content landing above only raises the offset, and rows above re-measured keep the place (the offset falls with the content, the gap stays);
 * - content shrinking or the keyboard falling clamps the offset to the end (the gap falls to nothing);
 * - the keyboard rising shrinks the view and leaves the offset;
 * - rows growing below move the gap and not the offset, and a reader's scroll that arrives with them still falls and raises the gap, so it counts.
 * It reads the events and nothing else, so a scroll that arrives as ONE event right after the content changed counts, and no length of the content or the
 * view has to be remembered (a length goes stale with no event to refresh it).
 *
 * The pin comes back (`home`) only for the person's move into the end: the offset ROSE and the gap FELL to the end's reach. A clamp (the offset falling to a
 * shorter end), rows below shrinking and rows above growing are not that, so a list left by the reader is never re-pinned by the app's own layout: it sits
 * at its end unpinned, with the circle showing, until the person scrolls to it or taps it.
 * While a finger is on the list (or its fling glides) the drag latch owns the pin and this leaves it alone.
 */
export const REST_AWAY = 8;
/**
 * A step needs the end to move away by more than this share of what the offset fell. A reader's scroll raises the gap by what it fell; a clamp (the view growing as
 * the keyboard hides, a row shrinking) lowers the offset and leaves the gap where it was, give or take the rounding of a stale content length (pinwin-0.8 rep 4: a
 * 55 pt clamp with a gap of 0.3 took the pin).
 */
export const STEP_SHARE = 0.5;
/** Steps of a reader's scroll add up (`fall`) while each comes within this many ms of the one before. */
export const FALL_WINDOW_MS = 400;
/** An offset no list can have (Legend parks unused rows at -1e7, and once iOS took one for its reference): no scroll of anyone's, read by nothing. */
export const LOST_PT = 100_000;
export const lostOffset = (y: number, contentHeight: number): boolean => {
  "worklet";
  return y < -LOST_PT || y > contentHeight + LOST_PT;
};
/** How far (pt) an event's offset may be from the aim of a write of the app's and still be its landing (the list rounds). */
export const LAND_SLOP = 1;
/** A write whose aim is within this of where the list stood moves nothing, so no event of its own comes: it is not recorded (nothing would ever consume it). */
export const NOOP_PT = 0.5;
/** How many writes in flight are kept (they land in order, a frame or three after they were issued). */
export const WRITES_KEPT = 6;
/**
 * How long a write can be in flight, in UI frames (counted by the frame callback of ./useEndFollower.ts, so a slow device ages them as slowly as it lands them):
 * a scrollTo of the UI thread is a view command that is run a frame or three after it is issued. A write not seen to land by then never will: the list was
 * already at the clamp, or it was overwritten. It is dropped, so a still list cannot keep a record that a later event of the person's would be taken for.
 */
export const WRITE_FRAMES = 8;
/** The same for an animated scroll (a reveal): the time the platform's animation takes (about a quarter of a second) in frames, with room for dropped ones. */
export const GLIDE_FRAMES = 40;
/**
 * How long (ms, the UI thread's clock) a declaration of the list's own move (below) can explain a scroll event. The list declares the move when it makes it (it moves its
 * place-keeping spacer, and the scroll view's own keeping of the place turns that into an offset at the next native mount: 20 to 130 ms later on the emulator, measured).
 * After this a declaration explains nothing, so a reader's scroll is never taken for a move the list made long ago, whatever the chat did in between. It is a time and not a
 * count of frames: the frame loop sleeps on an idle chat, and a count that stops with it leaves a declaration standing for as long as the chat is quiet.
 */
export const DECLARE_MS = 250;
/**
 * A write of the app's to the thread's offset, as the UI thread issued it: `intent` is the person's intent at that moment (the pin's break counter), `from` where the
 * list stood, `to` where it was aimed, `at` the frame it was issued in. A `glide` is an animated scroll (a reveal): every offset between `from` and `to` is its own
 * until it lands at `to`. Any other write can only land between `from` and its aim (clamped to the list's end).
 */
export type AppWrite = { seq: number; intent: number; from: number; to: number; glide: boolean; at: number };
/**
 * A move of the list's own, declared where it is made: Legend List keeps the reader's place through a row above the view that was measured again, and moves the offset by
 * `delta` (negative: the row got shorter, so the offset falls with the content). The list declares it before the offset moves (`at`: the UI thread's clock, ms). It is the
 * list's write, and, like the app's, never the person's scroll: the event that shows it is no step and no rise, by the part of it that is `delta`, for DECLARE_MS.
 */
export type Shift = { delta: number; at: number };
/**
 * The writes that have not been seen to land, oldest first, the moves of the list's own that have been declared and not seen either, and the frame count the writes are
 * aged by. `tickedAt`: the timestamp of the UI frame that last aged them (two frame callbacks in one frame, a second transcript over the chat, age them once).
 */
export type AppWrites = { seq: number; frame: number; tickedAt: number; list: AppWrite[]; shifts: Shift[] };
export function noWrites(): AppWrites {
  "worklet";
  return { seq: 0, frame: 0, tickedAt: -1, list: [], shifts: [] };
}
const clampAim = (to: number, end: number): number => {
  "worklet";
  return Math.max(0, Math.min(to, end));
};
/**
 * The app writes `to` while the list stands at `from`, under `intent`. `end` is where the list's own end is, when it is known now (an event's own reading): a write that
 * the clamp turns into no move (the list stands at its end and it is aimed past it) has no landing, so it is not recorded.
 * `inFlight`: the write is a command that has not reached the scroll view yet (the list's own scrollTo from the JS thread); it is recorded even when it would move nothing from where
 * the list stands now, as the view may be somewhere else when it runs.
 */
export function writeIssued(w: AppWrites, intent: number, from: number, to: number, glide = false, end: number | null = null, inFlight = false): AppWrites {
  "worklet";
  const aim = end === null ? to : clampAim(to, end);
  // a write that moves nothing has no landing, unless it is a command still on its way to the scroll view (`inFlight`: the list's own scrollTo, which the JS thread issues and the
  // view runs a few frames later): by then the reader may have moved the offset, and the command lands over it, from wherever it stood, back at the aim (an echo, written back)
  if (Math.abs(aim - from) <= NOOP_PT && !inFlight) return w;
  const seq = w.seq + 1;
  // the same aim again replaces the earlier write of it (the later one is the one whose landing is waited for)
  const kept = w.list.filter((r) => r.glide || glide || r.to !== to);
  const list = [...kept, { seq, intent, from, to, glide, at: w.frame }];
  return { ...w, seq, list: list.length > WRITES_KEPT ? list.slice(list.length - WRITES_KEPT) : list };
}
/**
 * One UI frame passes: the writes and shifts in flight age, and the ones past their flight are gone. `timestamp` is the frame's own (the frame callback's `info`): a
 * second callback in the same frame (a second transcript is mounted over the chat on the call screen, and each registers one) finds it already aged and changes nothing,
 * so a record's flight is counted in frames whatever the number of followers.
 */
export function writesTick(w: AppWrites, timestamp?: number): AppWrites {
  "worklet";
  if (timestamp !== undefined && timestamp <= w.tickedAt) return w;
  const frame = w.frame + 1;
  const list = w.list.filter((r) => frame - r.at <= (r.glide ? GLIDE_FRAMES : WRITE_FRAMES));
  return { ...w, frame, tickedAt: timestamp === undefined ? w.tickedAt : timestamp, list };
}
/** The declarations that can still explain an event at `now` (ms): those made within DECLARE_MS. */
function liveShifts(w: AppWrites, now: number): Shift[] {
  "worklet";
  return w.shifts.filter((r) => now - r.at <= DECLARE_MS);
}
/**
 * The list declares that it is moving the offset by `delta` to keep the reader's place (a row above measured again, a held place put back, a header that changed size),
 * `now` being the UI thread's clock (ms). The ones past DECLARE_MS are dropped here, so the record stays short on a chat where nothing is scrolled.
 */
export function shiftIssued(w: AppWrites, delta: number, now: number): AppWrites {
  "worklet";
  if (Math.abs(delta) <= NOOP_PT) return w;
  const shifts = [...liveShifts(w, now), { delta, at: now }];
  return { ...w, shifts: shifts.length > WRITES_KEPT ? shifts.slice(shifts.length - WRITES_KEPT) : shifts };
}
/** The sum of the shifts reported and not yet seen (sample builds log what an event took of it). */
export function shiftsLeft(w: AppWrites): number {
  "worklet";
  let sum = 0;
  for (const r of w.shifts) sum += r.delta;
  return sum;
}
/**
 * A scroll event moved the offset by `dy` since the one before it. The part of `dy` that the list declared it would move (the declarations of the same direction made within
 * DECLARE_MS, oldest first, each by its own amount) is the list's: `used` is that part (signed), and the declarations are spent by it. What is left of `dy` is for the rule
 * of the person's scroll to judge. Nothing else explains an event: no memory of offsets, no matching by size, no pass that a stood-at place gets.
 * The caller offers only an event that looks like a reader's scroll (`personMoved`: the offset fell while the end moved away). An event that cannot be one (the scroll view
 * clamping the offset to a content that got shorter: the gap stays) is no scroll up whatever explains it, so it must not spend what the move that does look like one needs:
 * the clamp and the keeping of the place come as two events, in that order, and the first took the declaration of the second (measured on the emulator, the twin session).
 * A declaration is spent only up to its own size, so a reader's scroll that comes while one waits loses at most that many points, for at most DECLARE_MS, never the scroll.
 */
export function shiftTaken(w: AppWrites, dy: number, now: number): { used: number; writes: AppWrites } {
  "worklet";
  const live = liveShifts(w, now);
  if (live.length === 0 || Math.abs(dy) <= NOOP_PT) return { used: 0, writes: live.length === w.shifts.length ? w : { ...w, shifts: live } };
  let left = Math.abs(dy);
  let used = 0;
  const shifts: Shift[] = [];
  for (const r of live) {
    if (left <= 0 || r.delta * dy <= 0) {
      shifts.push(r);
      continue;
    }
    const take = Math.min(Math.abs(r.delta), left);
    left -= take;
    used += Math.sign(dy) * take;
    const rest = Math.abs(r.delta) - take;
    if (rest > NOOP_PT) shifts.push({ delta: Math.sign(r.delta) * rest, at: r.at });
  }
  return used === 0 ? { used: 0, writes: live.length === w.shifts.length ? w : { ...w, shifts: live } } : { used, writes: { ...w, shifts } };
}
/** Whether an event at offset `y`, with the end `gap` below, is the landing of the write: at its aim (an aim past the list's own end is the end), on the way it took. */
function atAim(r: AppWrite, y: number, gap: number): boolean {
  "worklet";
  const end = y + gap;
  const aim = clampAim(r.to, end);
  // a write lands between where it started and where it was aimed; a clamp that put the list outside that (the content became shorter than the write's start:
  // a width, a text size) is the list's own move, with one exception: a write aimed at or past the end lands at the end, wherever the end is by then. The content
  // can shrink below the write's start in the frames it was in flight (the typing dots leave), and the write then lands clamped to the new end, below where it began.
  const onTheWay = aim >= Math.min(r.from, r.to) - LAND_SLOP && aim <= Math.max(r.from, r.to) + LAND_SLOP;
  const toTheEnd = r.to >= end - LAND_SLOP;
  if (!onTheWay && !toTheEnd) return false;
  return Math.abs(y - aim) <= LAND_SLOP;
}
/**
 * One scroll event against the writes in flight. `own`: it is the landing of a write issued under the intent that still stands. `echo`: it is the landing of a write
 * issued under an older intent (before the pin broke). Writes land in order, so the ones before the one that landed are consumed with it (a write that moved nothing
 * has no landing); a glide is consumed only when it reaches its aim. `lag` is how many frames the landed write was in flight (null: none landed).
 */
export function writeLanded(w: AppWrites, intent: number, y: number, gap: number): { own: boolean; echo: boolean; lag: number | null; writes: AppWrites } {
  "worklet";
  let landed = -1;
  let echo = false;
  let at = 0;
  for (const r of w.list) {
    const inside = r.glide ? y >= Math.min(r.from, r.to) - LAND_SLOP && y <= Math.max(r.from, r.to) + LAND_SLOP : atAim(r, y, gap);
    if (!inside) continue;
    if (r.seq > landed) {
      landed = r.seq;
      at = r.at;
    }
    if (r.intent < intent) echo = true;
  }
  if (landed < 0) return { own: false, echo: false, lag: null, writes: w };
  const list = w.list.filter((r) => (r.glide ? !(r.seq <= landed && atAim(r, y, gap)) : r.seq > landed));
  return { own: !echo, echo, lag: w.frame - at, writes: { ...w, list } };
}
/** The writes that can still land and be the app's: those of the intent that stands (a pin that is on again, a list that is another, a finger on the list). */
export function writesOfIntent(w: AppWrites, intent: number): AppWrites {
  "worklet";
  return w.list.some((r) => r.intent < intent) ? { ...w, list: w.list.filter((r) => r.intent >= intent) } : w;
}
/** A break of the pin ends the glides (an animated scroll the person interrupts is over, and its offsets are the person's now). */
export function writesAfterBreak(w: AppWrites): AppWrites {
  "worklet";
  return w.list.some((r) => r.glide) ? { ...w, list: w.list.filter((r) => !r.glide) } : w;
}
/**
 * What the next scroll event of one list is compared with. It belongs to its list: another list's events start from nothing.
 * `y`/`gap` are the last event; `fall`/`fallAt` the sum of the reader's steps and when the last one came.
 */
export type ScrollMemory = { key: string | undefined; y: number | null; gap: number; fall: number; fallAt: number };
export type ScrollEvent = {
  /** The offset, and how far the end is below what shows (pt), as the scroll event reports them. */
  y: number;
  gap: number;
  /** The clock (ms) of the event, for the steps' window. */
  at: number;
  /**
   * Where the person's scrolling DOWN brings the pin back (pt from the end, default REST_SLOP: the end itself). A phone's pin comes back by its latch (a drag let go
   * or a scroll at rest within RETURN_PT); the web has no such phases, so it passes the reach of its end.
   */
  back?: number;
  /**
   * Whether the person's own input is at hand (default true: a phone has its drag phases and the rule below is for everything else). A browser sets it from its input events
   * (./hand-on-list.ts `handNear`). When it is false, an offset that fell while the end moved is read as a step of the person's only if the end itself stayed where it was: a
   * fall with the end moved too is a clamp and growth that one scroll event carries together (the composer shorter by 48 pt as a reply's first lines land: the offset clamps
   * to the shorter content and the event arrives after the growth), and that is no scroll up.
   */
  person?: boolean;
  /**
   * The list declares every move it makes itself (Android, with the patched Legend List: its keep-the-place shifts, its scrolls to the end, ./end-follow.ts Shift and AppWrite),
   * so the part of a fall that nothing declared is the reader's, whatever the end did in the same event. `scrollLatch` sets `fall` from this (`declaredFall`); a platform that
   * does not declare (iOS, the web) leaves it off and keeps judging a fall by the gap.
   */
  declared?: boolean;
  /** The reader's part of the fall of this event (pt, set by `scrollLatch` on a list that declares). When present `scrollStep` takes it as the step and does not infer one from the gap. */
  fall?: number;
};
export const scrollStart = (key: string | undefined, y: number | null = null, gap = 0): ScrollMemory => {
  "worklet";
  return { key, y, gap, fall: 0, fallAt: 0 };
};
/** The end of the content has not moved between two events when its position (offset plus gap) differs by no more than this (pt: a scroll event's rounding). */
const END_STAYED_PT = 1;
/** Whether the end of the content stayed where it was between two events: the offset and the gap moved by the same amount the other way. */
function endStayed(from: ScrollMemory, e: { y: number; gap: number }): boolean {
  "worklet";
  return Math.abs(e.y + e.gap - ((from.y ?? 0) + from.gap)) <= END_STAYED_PT;
}
/** One scroll event of the list `key`: the pin after it, and the memory to compare the next with. */
export function scrollStep(pin: PinState, mem: ScrollMemory, key: string | undefined, e: ScrollEvent): { pin: PinState; memory: ScrollMemory } {
  "worklet";
  // another list's memory is nothing to this one: its first event is judged against nothing
  const from = mem.key === key && mem.y !== null ? mem : null;
  const fromY = from === null || from.y === null ? 0 : from.y;
  // a list that declares its own moves has already told how much of the fall is the reader's (`fall`); the others infer it from the gap
  const told = from !== null && e.fall !== undefined;
  const stepped = told
    ? (e.fall ?? 0) > NOOP_PT
    : from !== null && e.y < fromY && e.gap - from.gap > (fromY - e.y) * STEP_SHARE && (e.person !== false || endStayed(from, e));
  let fall = from === null ? 0 : from.fall;
  let fallAt = from === null ? e.at : from.fallAt;
  if (stepped && from !== null) {
    fall = (e.at - from.fallAt > FALL_WINDOW_MS ? 0 : from.fall) + (told ? (e.fall ?? 0) : fromY - e.y);
    fallAt = e.at;
  }
  const rose = from !== null && e.y > fromY && e.gap < from.gap;
  if (pin.touch !== 0) return { pin, memory: { key, y: e.y, gap: e.gap, fall: 0, fallAt: e.at } };
  // the person's move into the end: the offset rose and the gap fell to the end's reach (never a clamp, a row shrinking or the app's own mover: those leave the pin)
  if (rose && e.gap <= (e.back === undefined ? REST_SLOP : e.back))
    return { pin: pin.pinned ? pin : { pinned: true, touch: 0 }, memory: { key, y: e.y, gap: e.gap, fall: 0, fallAt: e.at } };
  if (stepped && fall > REST_AWAY && pin.pinned) return { pin: { pinned: false, touch: 0 }, memory: { key, y: e.y, gap: e.gap, fall, fallAt } };
  return { pin, memory: { key, y: e.y, gap: e.gap, fall, fallAt } };
}

/**
 * What the pin's latch holds for the scroll events of one list, all of it moved by events and never by a clock: the pin, what the next event is compared with, the
 * writes of the app's in flight (aged by UI frames, `writesTick`) and the person's intent (the count of breaks of the pin, and of the person's moves while it is off).
 */
export type Latch = { pin: PinState; mem: ScrollMemory; writes: AppWrites; intent: number };
export const latchStart = (): Latch => ({ pin: { pinned: true, touch: 0 }, mem: scrollStart(undefined), writes: noWrites(), intent: 0 });
/**
 * Whether an event is a move that only a person makes, against the one before it: the offset moves and the end moves the OTHER way by a good share of it (a scroll up
 * raises the gap, a scroll down lowers it). What the list and the keeper do leaves the end where it is (content landing above, rows re-measured above: the offset and
 * the content move together) or moves the offset the same way as the gap (a clamp to a shorter end), and is never that. Used for the intent while the pin is off, so a
 * move of the list's own can never make a write of the app's in flight an echo.
 */
export function personMoved(from: ScrollMemory, e: { y: number; gap: number }): boolean {
  "worklet";
  if (from.y === null) return false;
  const dy = e.y - from.y;
  const dg = e.gap - from.gap;
  if (Math.abs(dy) <= NOOP_PT) return false;
  return dy < 0 ? dg > -dy * STEP_SHARE : -dg > dy * STEP_SHARE;
}
/**
 * The reader's part of a fall in the offset, on a list that declares every move it makes itself (Android). Two things are not the reader's, and neither is read off the gap
 * (which goes stale when a row below the view changes size and fires no event: the typing dots leaving made a wheel notch of 64 pt read as "the gap fell", measured on the
 * emulator, rig history-3/rig/h3-pin-input runs 0 and 2):
 * 1. the scroll view's clamp to a shorter content. After a clamp the list stands at its end, so a fall is the reader's only as far as the list stands above that end now:
 *    `min(fall, gap)` of the event (the clamp is `fall - gap`, when positive);
 * 2. what the list declared it would move (`shiftTaken`: its keep-the-place shifts, FIFO, same direction, within DECLARE_MS), spent from the part that is left.
 * What remains is the reader's step, whatever the input (wheel, PageUp, arrow keys, D-pad, a screen reader, the scroll bar). A clamp event has nothing left after (1), so it
 * spends no declaration: the clamp and the keeping of the place come as two events, in that order, and the second needs its declaration.
 * Null when the event is no fall. The app's own writes (`writeLanded`) are judged before this and are not offered to it.
 */
export function declaredFall(from: ScrollMemory, e: { y: number; gap: number; at: number }, writes: AppWrites): { fall: number; writes: AppWrites } | null {
  "worklet";
  if (from.y === null) return null;
  const fell = from.y - e.y;
  if (!(fell > NOOP_PT)) return null;
  const candidate = Math.min(fell, e.gap);
  const taken = shiftTaken(writes, -candidate, e.at);
  return { fall: Math.max(0, candidate + taken.used), writes: taken.writes };
}
/**
 * One scroll event of the list `key` through the whole rule, pure so the races are tested as they happen (tests replay the events of a device log):
 * 1. a finger on the list: the person's, judged by the drag latch; writes in flight are the finger's to overwrite, so none is waited for;
 * 2. the landing of an app write of the intent that stands: the app's own, no step and no rise (the memory follows the offset);
 * 3. the landing of an app write of an OLDER intent (an echo): it never re-pins and the memory keeps the person's offset; `restore` is that offset, which the caller
 *    writes back (the write is recorded under the intent that stands, so its landing is the app's own);
 * 4. anything else is the person's (or the platform's) and goes through scrollStep. A break of the pin raises the intent; so does a move that only a person makes
 *    while the pin is off (`personMoved`), so a restore still in flight when the person scrolls again is itself an echo, and the latest offset of the person's is
 *    the one that stays. A move of the list's own or the keeper's (content landing above, a clamp) raises nothing.
 *    The list reports the moves it makes to keep the reader's place (`shiftIssued`) before the offset shows them, and the part of an event that is such a move is the list's:
 *    the event is judged from where the list put the offset (`shiftTaken`), so it is no step and no rise by that part.
 * `lag` is how many UI frames the write that landed had been in flight (sample builds log it).
 */
export function scrollLatch(s: Latch, key: string | undefined, e: ScrollEvent): { latch: Latch; restore: number | null; lag: number | null } {
  "worklet";
  if (s.pin.touch !== 0) {
    const step = scrollStep(s.pin, s.mem, key, e);
    return { latch: { pin: step.pin, mem: step.memory, writes: noWrites(), intent: s.intent }, restore: null, lag: null };
  }
  const hit = writeLanded(s.writes, s.intent, e.y, e.gap);
  const known = s.mem.key === key && s.mem.y !== null;
  if (hit.echo) {
    const back = known && s.mem.y !== null && Math.abs(s.mem.y - e.y) > NOOP_PT ? s.mem.y : null;
    const writes = back === null ? hit.writes : writeIssued(hit.writes, s.intent, e.y, back, false, e.y + e.gap);
    return { latch: { pin: s.pin, mem: s.mem, writes, intent: s.intent }, restore: back, lag: hit.lag };
  }
  if (hit.own) {
    const mem = known ? { ...s.mem, y: e.y, gap: e.gap } : scrollStart(key, e.y, e.gap);
    return { latch: { pin: s.pin, mem, writes: hit.writes, intent: s.intent }, restore: null, lag: hit.lag };
  }
  // the part of the move that the list said it was making (it keeps the reader's place through a row above that was measured again) is the list's: the event is then
  // judged from where the list put the offset, so a row that came in shorter by 18 pt while the reply below grew by 150 is not a scroll up of 18 pt that raised the end
  // On a list that declares its own moves a fall is judged by the declarations alone (`declaredFall`), not by the gap; every other event keeps the rule below.
  const told = e.declared === true && known ? declaredFall(s.mem, e, hit.writes) : null;
  const shift = told !== null ? null : known && s.mem.y !== null && personMoved(s.mem, e) ? shiftTaken(hit.writes, e.y - s.mem.y, e.at) : null;
  const mem = shift !== null && shift.used !== 0 && s.mem.y !== null ? { ...s.mem, y: s.mem.y + shift.used } : s.mem;
  const step = scrollStep(s.pin, mem, key, told !== null ? { y: e.y, gap: e.gap, at: e.at, back: e.back, person: e.person, fall: told.fall } : e);
  const broke = s.pin.pinned && !step.pin.pinned;
  const home = !s.pin.pinned && step.pin.pinned;
  const moved = !s.pin.pinned && !step.pin.pinned && known && (told !== null ? told.fall > NOOP_PT : personMoved(mem, e));
  const intent = broke || moved ? s.intent + 1 : s.intent;
  let writes = told !== null ? told.writes : shift === null ? hit.writes : shift.writes;
  if (broke) writes = writesAfterBreak(writes);
  if (home) writes = writesOfIntent(writes, intent);
  return { latch: { pin: step.pin, mem: step.memory, writes, intent }, restore: null, lag: null };
}

export type RestStep = "none" | "wait" | "end";
export function restStep(i: {
  /** The reader follows the end (the pin). */
  pinned: boolean;
  /** A finger is on the list, or its fling is gliding. */
  touching: boolean;
  /** Another writer has the thread: the spring is moving it, a send's window is open, the keyboard is carrying it. */
  busy: boolean;
  /** The app moved the list away from the end on purpose (a reveal) and has not been told it is back. */
  revealedAway: boolean;
  /** How far the end is below what shows (pt), as the list reports it. */
  gap: number;
  /** How many times in a row the list has been brought in without arriving. */
  tries: number;
}): RestStep {
  if (!i.pinned || i.touching || i.revealedAway || !(i.gap > REST_SLOP)) return "none";
  if (i.busy) return "wait";
  return i.tries >= REST_TRIES ? "none" : "end";
}

/** How long (ms) the window waits for that reading before it closes without it (a measure can fail to answer, ./focus-sync.ts). */
export const CLOSE_CHECK_MS = 300;

/**
 * What a window that would close does with the moment it is in, pure so the wiring can be tested (the component only supplies the clock and the reading):
 * - `ignore`: the reading came for a window that is gone (it closed, a new send opened another, the list unmounted), or nobody was waiting for it;
 * - `measure`: no reading is out yet; ask for one;
 * - `wait`: a reading is out and has not been waiting longer than CLOSE_CHECK_MS;
 * - `close`: the reading has not answered within CLOSE_CHECK_MS (close on time, as a window always did), or it answered and the row clears the composer;
 * - `glide` / `place`: it answered and the row is short of the composer (atClose).
 */
export type CloseGate = "ignore" | "measure" | "wait" | CloseStep;
export function closeGate(i: {
  /** When the reading was asked for; undefined when none is out. */
  checkAt: number | undefined;
  now: number;
  /** The reading has come back (the measure callback is running). */
  answered: boolean;
  /** The window and the list are the ones the reading was asked for. */
  sameWindow: boolean;
  below: number;
  /** You have taken the list (the pin is off). */
  taken: boolean;
  extended: boolean;
}): CloseGate {
  if (!i.sameWindow) return "ignore";
  if (i.answered) return i.checkAt === undefined ? "ignore" : atClose(i);
  if (i.checkAt === undefined) return "measure";
  return i.now - i.checkAt > CLOSE_CHECK_MS ? "close" : "wait";
}

/** What closeChecked reads and does, supplied by the thread (./Transcript.tsx). */
export type CloseWindow = { at: number; arrivedAt?: number; settled?: boolean; checkAt?: number; extended?: boolean };
export type CloseDeps = {
  now: () => number;
  /**
   * Asks for the last row's foot against the composer (`below`, pt; positive: under it). Returns false when it cannot be read at all (no list, no row).
   * `answer` runs when the reading comes back, with whether the window and list are still the ones it was asked for.
   */
  read: (answer: (below: number, sameWindow: boolean) => void) => boolean;
  /** Whether you have taken the list (the pin is off, read on the UI thread's latch). */
  taken: () => boolean;
  close: () => void;
  /** Bring the row in on the spring with the window kept open. */
  glide: (below: number) => void;
  /** Place the list there in one move (called after the window is closed). */
  place: (below: number) => void;
  probe: (line: string) => void;
};

/** Before a window closes: read the last row against the composer and decide (closeGate, atClose). Called each frame the window would close. */
export function closeChecked(w: CloseWindow, d: CloseDeps): void {
  const gate = closeGate({ checkAt: w.checkAt, now: d.now(), answered: false, sameWindow: true, below: 0, taken: false, extended: false });
  if (gate === "wait") return;
  if (gate === "close") {
    d.close();
    return;
  }
  w.checkAt = d.now();
  const asked = d.read((below, sameWindow) => {
    const step = closeGate({ checkAt: w.checkAt, now: d.now(), answered: true, sameWindow, below, taken: d.taken(), extended: w.extended === true });
    if (step === "ignore") return;
    w.checkAt = undefined;
    d.probe(`C check below=${Math.round(below * 10) / 10} ${step}`);
    if (step === "glide") {
      w.extended = true;
      w.at = d.now();
      w.arrivedAt = undefined;
      w.settled = true;
      d.glide(below);
      return;
    }
    d.close();
    if (step === "place") d.place(below);
  });
  if (!asked) {
    w.checkAt = undefined;
    d.close();
  }
}

/**
 * A row new to a window (the row you sent, the typing dots) is placed at an estimate until the list has measured it, a frame or two later, and the end it makes
 * is the estimate's: aimed at, the spring overshoots by what the estimate was off and the thread steps back when the measure lands (+155 pt, then -19 pt, measured on
 * a phone). So the aim waits for the new rows' own sizes, for at most SIZE_WAIT_MS (a row measured at its estimate says nothing).
 */
export const SIZE_WAIT_MS = 100;
export function newRowsUnsized({
  firstNew,
  count,
  sized,
  elapsedMs,
}: {
  firstNew: number;
  count: number;
  sized: (index: number) => boolean;
  elapsedMs: number;
}): boolean {
  if (elapsedMs >= SIZE_WAIT_MS) return false;
  for (let i = Math.max(0, firstNew); i < count; i++) if (!sized(i)) return true;
  return false;
}

/** The offset the list reaches at its end: its content and the room under it, less what shows. Never negative. */
export function endTarget({ contentLength, scrollLength }: { contentLength: number; scrollLength: number }): number {
  "worklet";
  const t = contentLength - scrollLength;
  return t > 0 ? t : 0;
}

/**
 * A cut (the jump to latest, a send with reduced motion, the screen's back to latest) moves the offset in one frame. The list draws only the rows near the
 * screen (its draw distance, 500 pt past each edge) and decides which rows its containers hold on the JS thread, so a cut that crosses more than a drawn range shows the
 * viewport over containers still holding the rows it left, until the commit that gives them the destination's rows reaches the screen: an empty screen for a frame or two
 * (measured on the GPU emulator: the whole band empty, 10 of 10 Remote jumps and 9 of 10 in the main chat). Moving the view through the list (`scrollToOffset`) does not
 * help, it sets the containers and sends the view in one turn, and the view arrives first (measured: still one blank frame). So the destination is asked for first
 * (`windowAt`, the containers for its rows, committed at the end of that turn), and the cut is made in a later frame. A cut within a drawn range needs neither.
 */
export const CUT_PREP_PT = 200;
export function cutNeedsPrep(distance: number): boolean {
  return Math.abs(distance) > CUT_PREP_PT;
}

/** What a window does this frame about a cut it is asked to make: ask the list for the destination's rows ("window", once for an end), or move (the follower's cut). */
export function moveRoute(i: { cut: boolean; distance: number; target: number; windowedTo: number | undefined }): "window" | "follower" {
  if (!i.cut) return "follower";
  if (i.windowedTo !== undefined && Math.abs(i.target - i.windowedTo) < CUT_PREP_PT) return "follower";
  return cutNeedsPrep(i.distance) ? "window" : "follower";
}

/**
 * The spring one step (exact for a critically damped spring and a target that holds over the step): `x` is the distance from the target.
 * Retargeting between steps changes `x` and keeps `vel`, so the motion has no step in position or in velocity.
 */
export function stepSpring(pos: number, vel: number, target: number, dt: number, omega: number): { pos: number; vel: number } {
  "worklet";
  const x = pos - target;
  const decay = Math.exp(-omega * dt);
  const pull = vel + omega * x;
  return { pos: target + (x + pull * dt) * decay, vel: (vel - pull * omega * dt) * decay };
}

/**
 * What the commit view (./FollowCommit.tsx) is shifted by while the spring moves: a value that is different at every frame of the move.
 *
 * Why the thread needs a view animating beside it: on Android's new architecture, a `scrollTo` made from the UI thread (the follower's only
 * move) is not applied frame by frame unless something else on the UI thread is animating too (Reanimated issue 9000; react-native-keyboard-controller
 * keeps an invisible view animating for the same reason). Alone, the follower's frames came out in clumps: filmed on the Xiaomi, the reply stood for
 * three frames and then jumped 30 pt. A send does not show it because the row that rises with the thread is such a view; a row of quick replies has no
 * rise, so it is this view that carries it. It wraps (modulo) to stay small, and moves by the spring's step, so no two frames of a move are alike.
 */
export const COMMIT_WRAP = 997;
export function commitShift(pos: number): number {
  "worklet";
  return -(pos % COMMIT_WRAP);
}

/**
 * The spring's next frame with its step held to `cap` (pt; 0: no cap). The spring is exact in time, so a frame that comes late (the UI thread busy: the
 * Xiaomi drew the glide of a row of quick replies every one to three frames) carries the thread by the speed times the wait, 73 px in one update at the
 * fastest. Held to `cap`, an update that comes late moves the thread by no more than that and the spring goes on from there: a late frame costs a little
 * time, never a jump. Nothing changes while frames come on time, since the step is then a fraction of the cap.
 */
export function capStep(prev: { pos: number; vel: number }, next: { pos: number; vel: number }, cap: number, dt: number): { pos: number; vel: number } {
  "worklet";
  if (cap <= 0) return next;
  const d = next.pos - prev.pos;
  if (d > cap) return { pos: prev.pos + cap, vel: Math.min(next.vel, cap / dt) };
  if (d < -cap) return { pos: prev.pos - cap, vel: Math.max(next.vel, -cap / dt) };
  return next;
}

/** Whether the spring has arrived. */
export function arrived(pos: number, vel: number, target: number): boolean {
  "worklet";
  return Math.abs(pos - target) < ARRIVED_PT && Math.abs(vel) < ENOUGH_SLOW;
}

/**
 * The target the follower takes from a reading of the list. While it moves it never takes one below where it is (a reading a frame stale, as the
 * composer collapses, would turn it back: a yo-yo); a smaller target is taken once it is at rest.
 */
export function taken(reading: number, pos: number, moving: boolean): number {
  "worklet";
  return moving && reading < pos ? pos : reading;
}

/**
 * Something other than the spring has moved the list: it is not where the spring last put it. A list that reads late (a frame or several behind, or not
 * at all while it is driven from the UI thread: the Android emulator held 5865.1 for 1.5 s while the spring went on) only ever reads BEHIND the commands,
 * in the direction of travel, so that is never another writer: counting it re-seeded the spring from the stale reading every frame and the 44 pt cap and
 * the glide never ran. Another writer is a list AHEAD of the command (Legend List placing a short or just-opened list), or one that has been read going
 * back by more than a few pt from its previous reading (`seen`; a lagging list stands still or climbs). `dir`: +1 when the spring is heading for a larger
 * offset, -1 for a smaller.
 */
export function movedElsewhere(here: number, commanded: number, seen: number, dir: number): boolean {
  "worklet";
  if ((here - commanded) * dir > 3) return true;
  return (seen - here) * dir > 3;
}

/** The spring's state across frames: `cmd` is where it last put the list, `seen` what the list last read. */
export type FollowState = { pos: number; vel: number; cmd: number; seen: number };

/**
 * One frame of the follower, pure: from what the list reads (`here`) and the spring's state, the next state and where to put the list. The hook
 * (./useEndFollower.ts) applies it each UI frame; the tests run it against lists that read late.
 */
export function followFrame(
  s: FollowState,
  i: { here: number; target: number; dt: number; omega: number; cap: number; cut: boolean },
): { s: FollowState; to: number; done: boolean } {
  "worklet";
  let pos = s.pos;
  let vel = s.vel;
  const dir = i.target >= s.cmd ? 1 : -1;
  if (movedElsewhere(i.here, s.cmd, s.seen, dir)) pos = i.here;
  if (i.cut) {
    pos = i.target;
    vel = 0;
  } else {
    const next = capStep({ pos, vel }, stepSpring(pos, vel, i.target, i.dt, i.omega), i.cap, i.dt);
    pos = next.pos;
    vel = next.vel;
  }
  const done = arrived(pos, vel, i.target);
  const to = done ? i.target : pos;
  return { s: { pos: done ? i.target : pos, vel: done ? 0 : vel, cmd: to, seen: i.here }, to, done };
}

/**
 * How far short of the end the spring first aims (pt): the rows that arrive with a message (the typing dots' row measures 57.8, then 55.6) settle a few
 * pt after the first reading, and an end that has dropped below where the list stands is not eased to: the list clamps to it at once, in one frame. Aimed
 * a little short, the list is never past the end it settles at; the last few pt are then eased to once the window has been quiet (`settle`). A cut, and a
 * move shorter than a few pt, take none.
 */
export const SLACK_PT = 4;
export function slackFor(distance: number, cut: boolean): number {
  "worklet";
  if (cut) return 0;
  const s = distance / 4;
  return s <= 0 ? 0 : s > SLACK_PT ? SLACK_PT : s;
}

/**
 * The composer collapsing from the lines you typed to one, after the send: the end the list can reach drops by that much, a few frames after the
 * press, as the composer's new height reaches the list. The press knows how much (the capsule's height then, less its one-line height), so the first
 * readings of the end are taken less it (the cut lands where the list will end, not above it), until a reading shows the collapse has come.
 */
export function collapseAt(capsuleHeight: number, oneLine: number): number {
  return capsuleHeight - oneLine > 2 ? capsuleHeight - oneLine : 0;
}

/** Whether the list's content has just shrunk by (about) the composer's collapse, from one reading to the next. */
export function collapseSeen(before: number, now: number, pending: number): boolean {
  return pending > 0 && before - now >= pending * 0.5;
}

/** How long (ms) after the press the composer's collapse is expected: past it, a collapse that never came is given up. */
export const COLLAPSE_WAIT_MS = 500;

/** A row at the end that grows by more than this (pt) after the send has had its beat is a reply growing, not the send settling (the dots' row settles by 2 pt). */
export const REPLY_LINE_PT = 8;
/** The send's beat (ms): the row you sent, the dots and the composer's collapse settle within it. */
export const REPLY_AFTER_MS = 350;

/**
 * Whether a size change is the reply's own line: the row at the end, already followed since before this, growing by a line, after the send's beat. Those are the
 * plain follow's, one frame, as before the send had a window: a window kept open for each line follows it late (the line sits under the composer meanwhile) and,
 * with lines arriving faster than it can go quiet, runs to its limit and leaves a spring aimed at an end the list has long left.
 */
export function replyLine({ followed, grew, sinceSendMs }: { followed: boolean; grew: number; sinceSendMs: number }): boolean {
  return followed && grew > REPLY_LINE_PT && sinceSendMs > REPLY_AFTER_MS;
}

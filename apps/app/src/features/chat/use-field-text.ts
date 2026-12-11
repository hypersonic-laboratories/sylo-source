/**
 * The composer's field holds its own words. React never hands them back to it on a keystroke: the field is uncontrolled, the draft store
 * (./draft.ts) hears each change, and only the facts drawn from it ("are there words") wake a component. So typing is not a React commit, and
 * cannot queue behind a streaming reply's commits.
 *
 * Words that arrive from elsewhere (a to-do's button, a recording written down, a restored draft, a switch of side chat, a paste on the web) are
 * put in the field here, in the field that is already on screen: it is never drawn again, so it keeps its focus, the keyboard stays up and the
 * list does not move. Emptied, the field clears itself; the web writes the textarea's value. A phone has no call that sets words in a field a
 * controlled `value` does not own (React Native 0.86 has `clear` and `setSelection`, and its text-setting command needs an event count only the
 * field keeps), so the field is handed the words as its `value` for one commit, which React Native puts in the field with the right event count,
 * and the `value` is let go again. React Native sends a `value` only when it differs from the last words it saw, and a `clear` is not something
 * it sees: words put back that are the very words typed before a clear (a held send cancelled) go by way of an empty `value` first.
 *
 * Four rules keep that honest:
 * - The field follows the draft one microtask later, reading the draft then: words cleared and put back in the same tick (a send that comes back
 *   held, a side chat's switch) fold into nothing instead of a clear and a push.
 * - Words put in with `setDraft(text, { focus: true })` take focus with them, the cursor at their end.
 * - The draft and the screen agree. A key typed in the field during the push is not lost or kept unseen: once the words are in, what the field
 *   was given is compared to the draft, and it is given the draft again if a key got in between.
 * - A clear is a request to the field, not an event it answers, and a key typed before the request lands goes in after the words being cleared (the phone's
 *   drops a clear as stale once a key has moved the field's own count: "alpha" sent, "beta" typed 70 ms later, a field reading "alphabeta", sent as one).
 *   So the words a clear is for are remembered for a moment (`cleared`): the next words typed that still begin with them are the stale words with the new
 *   keys behind them, and only the keys are kept: they are put in the field, and the draft is just them. Nothing typed is dropped and nothing is merged.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import type { TextInputInstance } from "@/ui/rn-refs";
import { clearField } from "./clear-field";
import { chatDraft, type Draft } from "./draft";

/**
 * What the field is drawn with. `base` is its starting words (a field that is never drawn again); `value` is set for the commit that puts `base`
 * in a field already on screen, and let go after it (a controlled field would need a commit per key). `later`: the words still to be handed as
 * `value` after an empty one. `n` counts the pushes, so a stale step is told from the current one.
 */
type Drawn = { n: number; base: string; value: string | undefined; later: string | null; focus: boolean };

/** How long (ms) after a clear the field is laid out once more, in case the phone had not cleared it when the first was measured. */
export const RELAYOUT_LATE_MS = 150;

/** How long (ms) typing is quiet before the field is brought to the keys typed behind words that were to be cleared. */
export const QUIET_MS = 160;

/**
 * How long (ms) after a clear its words may still stand in the field. The race is one round trip to the native field (measured: keys 12 to 85 ms behind a
 * send), so a change that begins with the sent words later than this is the person's own (a glided word, a tapped suggestion, a paste), and is kept whole.
 * The window is closed by a timer armed at the clear, never by reading the clock when a change is handled: a JS thread busy for longer than the window
 * (a long thread rendering on a slow phone) handles the changes that were queued behind the clear before the timer, and so still counts them as inside it.
 * (A change event carries no time of its own, and a native clock is not this one's.)
 */
export const CLEARED_MS = 500;

/** Whether `typed` is the words a clear was asked of with new keys behind them: the clear did not land before they were typed. Pure, so it is tested without a field. */
export function staleBefore(cleared: { text: string; open: boolean }, typed: string): boolean {
  return cleared.open && typed.length > cleared.text.length && typed.startsWith(cleared.text);
}

export function useFieldText(field: RefObject<TextInputInstance | null>, draft: Draft = chatDraft) {
  const { get: getDraft, set: setDraft, subscribe: subscribeDraft, takeFocusAsked } = draft;
  const [drawn, setDrawn] = useState<Drawn>(() => ({ n: 0, base: getDraft(), value: undefined, later: null, focus: false }));
  /** The words the field holds, as far as this knows: what it was drawn with, what was typed in it, what was put in it. */
  const shown = useRef(drawn.base);
  /** The last words React Native saw in the field (typed, or handed as `value`); a clear does not change them. */
  const seen = useRef<string | undefined>(undefined);
  /**
   * The field's words were last put in by a push (a handed-off request, a to-do's words, a restored draft) and not typed since. A phone's `clear` is
   * a command carrying the event count React Native last heard of the field, and the field drops it as stale when the words got in by a push (the
   * native count moved with no event for React Native to hear): the field kept the sent words, drawn over its placeholder, on Android after a handed-off
   * Audit or Edit. Words that came by a push are emptied by a push of nothing, which React Native sends with the count it holds for the field.
   */
  const pushed = useRef(drawn.base !== "");
  /**
   * The words a clear was asked of, and when: while it may not have landed, the words typed that begin with them are those words and the keys behind.
   * Set when the draft goes empty over words in the field. `keys`: the clear is known not to have landed (the field's own words begin with the cleared ones),
   * so every key that follows is behind them too, and the field is brought to the keys alone once typing is quiet (`timer`).
   */
  const cleared = useRef<{ text: string; open: boolean; keys: boolean; timer?: ReturnType<typeof setTimeout>; expire?: ReturnType<typeof setTimeout> } | null>(
    null,
  );
  const endCleared = () => {
    clearTimeout(cleared.current?.timer);
    clearTimeout(cleared.current?.expire);
    cleared.current = null;
  };
  useEffect(() => endCleared, []);
  /** Counts the clears of a phone's field, so the composer can lay the field out again (see the return value). */
  const [relayouts, setRelayouts] = useState(0);
  /** A clear was made and the field has not reported its size since. */
  const sizeDue = useRef(false);
  const lateRelayout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(lateRelayout.current), []);
  /** Brings the field to the draft (set by the effect that follows the draft). */
  const follow = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    let queued = false;
    const apply = () => {
      queued = false;
      const focusAsked = takeFocusAsked();
      if (!alive) return;
      const text = getDraft();
      const node = field.current;
      if (text === shown.current) {
        if (focusAsked) node?.focus();
        return;
      }
      // words put in the field (a restore, a draft) are the field's own again: what was cleared before them is no longer in front of anything typed
      if (text !== "") endCleared();
      else if (shown.current !== "") {
        endCleared();
        // only the phone's field answers a clear late: the web's textarea is written in this same tick, so nothing can be typed behind the old words
        if (Platform.OS !== "web") {
          const c: NonNullable<typeof cleared.current> = { text: shown.current, open: true, keys: false };
          c.expire = setTimeout(() => {
            c.open = false;
          }, CLEARED_MS);
          cleared.current = c;
        }
      }
      shown.current = text;
      if (Platform.OS === "web") {
        if (node) {
          const area = node as unknown as HTMLTextAreaElement;
          area.value = text;
          if (focusAsked) {
            node.focus();
            area.setSelectionRange?.(text.length, text.length);
          }
        }
      } else if (text === "" && !pushed.current) {
        if (node) clearField(node);
        if (focusAsked) node?.focus();
        // A phone's clear sends React Native no state update (only a typed change does), so the layout never measures the field again and a multi-line field
        // keeps the tall box of the lines it held until a key is typed. Counting the clear lets the composer nudge a style of the field, which makes the layout
        // measure it again. The clear itself runs on the phone's UI thread later than this commit, and a measure that came first still saw the lines (measured: 2 of
        // 30 sends stayed tall with a nudge at the clear alone), so it is counted again when the field reports its size after the clear, and once more after a moment.
        setRelayouts((n) => n + 1);
        sizeDue.current = true;
        clearTimeout(lateRelayout.current);
        lateRelayout.current = setTimeout(() => setRelayouts((n) => n + 1), RELAYOUT_LATE_MS);
      } else {
        // the same words React Native last saw would not be sent: an empty value first (the field was cleared, so it shows nothing new)
        const reset = text === seen.current;
        setDrawn((d) => ({ n: d.n + 1, base: text, value: reset ? "" : text, later: reset ? text : null, focus: focusAsked }));
      }
    };
    const soon = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(apply);
    };
    follow.current = soon;
    soon(); // words put in between the first draw and this effect
    // a key typed in the field leaves the draft where the field already is: nothing to follow, no microtask
    const stop = subscribeDraft(() => {
      if (getDraft() !== shown.current) soon();
    });
    return () => {
      alive = false;
      stop();
    };
  }, [field]);

  // the commit that handed the field words: they are in (React Native's own layout effect ran first), so the cursor goes to their end (a phone
  // starts it at the front), focus is asked when the words came with that, and the value is let go
  useLayoutEffect(() => {
    if (drawn.value === undefined) return;
    if (drawn.later !== null) {
      seen.current = drawn.value;
      setDrawn({ ...drawn, value: drawn.later, later: null });
      return;
    }
    seen.current = drawn.value;
    shown.current = drawn.base; // a key typed in the field since is only in the draft, so the draft is followed again
    pushed.current = drawn.base !== "";
    const node = field.current;
    if (drawn.focus) node?.focus();
    node?.setSelection(drawn.base.length, drawn.base.length);
    setDrawn((d) => (d.n === drawn.n ? { ...d, value: undefined } : d));
    follow.current();
  }, [drawn, field]);

  return {
    /** Changes with every clear of a phone's field: the composer folds it into a style of the field (an unseen sub-pixel change) so the field is measured again, one line tall. */
    relayouts,
    /** For the field's onContentSizeChange: the first one after a clear is the clear having landed, so the field is laid out again from the words it holds now. */
    sized() {
      if (!sizeDue.current) return;
      sizeDue.current = false;
      setRelayouts((n) => n + 1);
    },
    /** Props for the field: its starting words, and the words to put in now (only for the commit that puts them in). Its key never changes. */
    defaultValue: drawn.base,
    value: drawn.value,
    /** For the field's onChangeText. */
    typed(text: string) {
      const stale = cleared.current;
      if (stale !== null && (stale.keys || staleBefore(stale, text)) && text.length > stale.text.length && text.startsWith(stale.text)) {
        // the clear has not reached the field: the sent words still stand in front of what was just typed. Keep the keys, take the words out. The field
        // drops a words-push as stale while keys are still arriving (its count moves with each), so the keys are put in at once and again when typing is quiet.
        const keys = text.slice(stale.text.length);
        stale.keys = true;
        seen.current = text;
        shown.current = keys;
        setDraft(keys);
        setDrawn((d) => ({ n: d.n + 1, base: keys, value: keys, later: null, focus: false }));
        clearTimeout(stale.timer);
        stale.timer = setTimeout(() => {
          if (cleared.current !== stale) return;
          cleared.current = null;
          const now = getDraft();
          if (now !== "" && now === shown.current) setDrawn((d) => ({ n: d.n + 1, base: now, value: now, later: null, focus: false }));
        }, QUIET_MS);
        return;
      }
      endCleared();
      pushed.current = false;
      shown.current = text;
      seen.current = text;
      setDraft(text);
    },
  };
}

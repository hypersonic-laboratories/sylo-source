/**
 * ClampedText, web and the desktop apps: a text cut to `limit` lines (one or more) at a word, with a closing "…" (the rule is in clamp.ts, the search in clampDom.ts). The
 * browser's own line clamp ends the last line at the character it runs out on ("a tiny leathe…"), so the text is fitted on the real element, in a layout
 * effect, before the browser paints: nothing is ever seen cut mid-word, and nothing jumps. The text is refitted from the full text whenever the element's
 * width changes (a window drag, a row that widens), the fonts finish loading, or the text or its type changes, and only then. A text of one line keeps the rest
 * of its text after the cut, unseen and in the flow (`announce`), so its box is the room its parent gives the whole text, never the width of its cut: the cut
 * is a function of the room, and a box that hugs its words grows back with its row. React keeps the full text as its own, so a text that is the same is never written over.
 */
import { type Ref, useCallback, useLayoutEffect, useRef } from "react";
import { Text as RNText, StyleSheet } from "react-native";
import type { ClampedTextProps } from "./ClampedText.types";
import { clip, cutIndices, endedAt, holds } from "./clamp";
import { announce, type Fit, fitAll } from "./clampDom";

/** No box is wider than this (px): a text longer than its lines hold there is drawn from its start only, so the browser lays out a few lines of a 30 KB email, not all of it. */
const WIDEST_BOX = 4096;

/**
 * One observer and one font listener for every clamped text of the page, not one of each per text: a list of a few hundred one-line rows would otherwise set up as many.
 * A text is refitted when its element's width changes and when the fonts finish loading.
 */
const refits = new WeakMap<Element, () => void>();
const live = new Set<() => void>();
let observer: ResizeObserver | undefined;

function watch(node: HTMLElement, resized: () => void, refit: () => void): () => void {
  refits.set(node, resized);
  live.add(refit);
  if (typeof ResizeObserver !== "undefined") {
    observer ??= new ResizeObserver((entries) => {
      for (const entry of entries) refits.get(entry.target)?.();
    });
    observer.observe(node);
  }
  if (live.size === 1 && typeof document !== "undefined") document.fonts?.addEventListener("loadingdone", refitAll);
  return () => {
    observer?.unobserve(node);
    refits.delete(node);
    live.delete(refit);
    if (live.size === 0 && typeof document !== "undefined") document.fonts?.removeEventListener("loadingdone", refitAll);
  };
}

function refitAll(): void {
  for (const refit of live) refit();
}

/**
 * The texts waiting to be cut. A text asks from its layout effect, as every text of a commit does in turn; they are cut together in the microtask that follows
 * (still before the browser paints), side by side, so a list of rows costs a few layouts, not a few for each row.
 */
type Waiting = { readonly fit: Fit; readonly text: string; readonly measured: () => void };
const waiting = new Map<HTMLElement, Waiting>();

function cut(item: Waiting): void {
  waiting.set(item.fit.el, item);
  if (waiting.size === 1) queueMicrotask(cutWaiting);
}

function cutWaiting(): void {
  const items = [...waiting.values()];
  waiting.clear();
  const shown = fitAll(items.map((i) => i.fit));
  // what is written first (the screen reader's text, and for a line the unseen rest that keeps its room), then what is read, each in one pass
  items.forEach((item, k) => announce(item.fit.el, item.text, shown[k] as string, item.fit.limit === 1 ? item.fit.bounded : undefined));
  items.forEach((item) => item.measured());
}

export function ClampedText({ text, limit, textStyle, cap, rest }: ClampedTextProps) {
  const el = useRef<HTMLElement | null>(null);
  const { ref: outer, ...props } = rest;
  const set = useCallback(
    (node: unknown) => {
      el.current = node as HTMLElement | null;
      const out: Ref<RNText> | undefined = outer;
      if (typeof out === "function") out(node as RNText | null);
      else if (out) out.current = node as RNText | null;
    },
    [outer],
  );
  // the type that decides where the lines break, so a change of it refits (the width and the fonts loading are watched below)
  const flat = StyleSheet.flatten(textStyle);
  const face = `${flat?.fontSize}|${flat?.fontWeight}|${flat?.fontFamily}|${flat?.letterSpacing}|${flat?.lineHeight}|${cap}`;

  useLayoutEffect(() => {
    const node = el.current;
    if (node === null || typeof node.scrollHeight !== "number") return;
    let seen = -1;
    const fit = () => {
      seen = node.clientWidth;
      // not laid out (hidden, or a line of text inline in another): nothing to fit to yet, and the observer says when it is
      if (seen <= 0) return;
      // only what the lines can hold is measured, however long the text is
      const em = Number.parseFloat(getComputedStyle(node).fontSize) || 16;
      const bounded = clip(text, holds(limit, seen, em));
      cut({
        fit: { el: node, limit, bounded, clipped: bounded !== text, cutsOf: (tier) => cutIndices(bounded, tier), ended: (end) => endedAt(text, end) },
        text,
        // the width the text has once it is cut: a line keeps the room of the whole text, so this is the room, whatever the cut
        measured: () => {
          seen = node.clientWidth;
        },
      });
    };
    fit();
    // a resize is a refit only when the width is not the one this text was fitted to (its own cut changing the box is not a change)
    const stop = watch(node, () => (node.clientWidth === seen ? undefined : fit()), fit);
    return () => {
      stop();
      waiting.delete(node);
    };
  }, [text, limit, face]);

  return (
    <RNText ref={set} {...props} numberOfLines={limit} maxFontSizeMultiplier={cap} style={textStyle}>
      {clip(text, holds(limit, WIDEST_BOX, flat?.fontSize ?? 16))}
    </RNText>
  );
}

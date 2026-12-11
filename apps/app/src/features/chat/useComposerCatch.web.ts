// The composer takes focus when it appears and catches a text paste that lands on nothing (./composerCatch.ts says why).
// Mouse-and-keyboard devices only: on a phone's browser a focused field raises the keyboard.
import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";

import { droppedPasteText, insertAt, type PasteTarget, shouldAutofocus, strayPasteText } from "./composerCatch";

const finePointer = () => typeof window !== "undefined" && !!window.matchMedia?.(t`(hover: hover) and (pointer: fine)`).matches;

const asTarget = (node: EventTarget | Element | null): PasteTarget | null => {
  if (!(node instanceof HTMLElement)) return null;
  return { tagName: node.tagName, isContentEditable: node.isContentEditable, inDialog: !!node.closest('[role="dialog"],[aria-modal="true"]') };
};

// a composer left mounted under another screen has no size
const shown = (el: HTMLElement) => el.getClientRects().length > 0;

// Type `text` over start..end of the field: one undo step and the same beforeinput/input a typed word gives, so the draft follows.
function putIn(node: HTMLTextAreaElement, start: number, end: number, text: string): void {
  node.focus({ preventScroll: true });
  node.setSelectionRange(start, end);
  let typed = false;
  try {
    typed = document.execCommand("insertText", false, text);
  } catch {
    typed = false;
  }
  if (typed) return;
  // no execCommand: write the words and say so the way an input does (the draft reads the field on input)
  const want = insertAt(node.value, start, end, text);
  node.setRangeText(text, start, end, "end");
  if (node.value !== want.value) return;
  node.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
}

export function useComposerCatch({
  field,
  getDraft,
  setDraft,
  ready,
}: {
  field: { current: unknown };
  getDraft: () => string;
  setDraft: (text: string) => void;
  ready: boolean;
}): void {
  const live = useRef({ getDraft, setDraft, ready });
  useEffect(() => {
    live.current = { getDraft, setDraft, ready };
  });
  const taken = useRef(false);

  // why a retry: the field can be undrawn on the frame it mounts, so it is looked for again for half a second
  useEffect(() => {
    if (!ready || taken.current) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const node = field.current instanceof HTMLElement ? field.current : null;
      if (node && shown(node)) {
        if (shouldAutofocus({ finePointer: finePointer(), composerReady: true, active: asTarget(document.activeElement) })) {
          taken.current = true;
          node.focus({ preventScroll: true });
        }
        return;
      }
      if (++tries < 30) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [ready, field]);

  // a text paste the browser accepted and then inserted nothing (droppedPasteText says when and why): the words go in at the selection the
  // paste was aimed at, the way typing them would
  useEffect(() => {
    type Watch = {
      paste: ClipboardEvent;
      node: HTMLTextAreaElement;
      text: string;
      before: string;
      start: number;
      end: number;
      inserted: boolean;
      refused: InputEvent | null;
    };
    let watch: Watch | null = null;
    const onPaste = (e: ClipboardEvent) => {
      const node = field.current;
      if (!(node instanceof HTMLTextAreaElement) || e.target !== node) return;
      if (Array.from(e.clipboardData?.types ?? []).includes("Files")) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (!text) return;
      const w: Watch = {
        paste: e,
        node,
        text,
        before: node.value,
        start: node.selectionStart ?? node.value.length,
        end: node.selectionEnd ?? node.value.length,
        inserted: false,
        refused: null,
      };
      watch = w;
      // the browser's paste runs to its end inside this task: look once it has
      setTimeout(() => {
        if (watch === w) watch = null;
        const words = droppedPasteText({
          text: w.text,
          prevented: w.paste.defaultPrevented || !!w.refused?.defaultPrevented,
          inserted: w.inserted,
          before: w.before,
          after: w.node.value,
        });
        if (words !== null && w.node.isConnected) putIn(w.node, w.start, w.end, words);
      }, 0);
    };
    const onBeforeInput = (e: InputEvent) => {
      if (watch && e.target === watch.node && e.inputType === "insertFromPaste") watch.refused = e;
    };
    const onInput = (e: Event) => {
      if (watch && e.target === watch.node && (e as InputEvent).inputType === "insertFromPaste") watch.inserted = true;
    };
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("beforeinput", onBeforeInput, true);
    document.addEventListener("input", onInput, true);
    return () => {
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("beforeinput", onBeforeInput, true);
      document.removeEventListener("input", onInput, true);
    };
  }, [field]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const node = field.current instanceof HTMLElement ? field.current : null;
      const text = strayPasteText({
        target: asTarget(e.target),
        types: e.clipboardData?.types,
        text: e.clipboardData?.getData("text/plain") ?? "",
        composerReady: !!node && live.current.ready && shown(node),
        defaultPrevented: e.defaultPrevented,
      });
      if (text === null || !node) return;
      e.preventDefault();
      const next = live.current.getDraft() + text;
      live.current.setDraft(next);
      node.focus({ preventScroll: true });
      // the field has the words at once (./use-field-text.ts); the caret goes to the end of them on the next frame
      requestAnimationFrame(() => {
        if (field.current instanceof HTMLTextAreaElement) field.current.setSelectionRange(next.length, next.length);
      });
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [field]);
}

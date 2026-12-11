// The web composer's web addresses, coloured as links in the field's own words. A textarea draws no styled spans, so a layer behind it (the same box, the
// same type, the same wrapping) draws the words with each address coloured, and the textarea's own words are let go transparent while the layer is on:
// the caret, the selection, the undo stack, the IME and a paste are all the textarea's, untouched. It is plain DOM written on each change of the words, never
// a React commit: typing wakes nothing (./use-field-text.ts). With no address in the words the layer is off and the field is exactly as it was.
import { useEffect, useRef } from "react";

import type { Draft } from "./draft";
import { draftParts, hasLink } from "./draft-links";

/** The type and box of the textarea the layer must share to wrap where it wraps. */
const SHARED = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariantLigatures",
  "letterSpacing",
  "lineHeight",
  "textAlign",
  "textIndent",
  "textTransform",
  "tabSize",
  "direction",
  "wordBreak",
  "wordSpacing",
  "hyphens",
  "paddingTop",
  "paddingBottom",
  "paddingLeft",
  "borderTopWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderRightWidth",
] as const;

export function useDraftLinkPaint({ field, draft, linkColor }: { field: { current: unknown }; draft: Draft; linkColor: string }): void {
  const linkColorRef = useRef(linkColor);
  linkColorRef.current = linkColor;
  useEffect(() => {
    const area = field.current instanceof HTMLTextAreaElement ? field.current : null;
    const host = area?.parentElement;
    if (!area || !host) return;
    const layer = document.createElement("div");
    const words = document.createElement("div");
    layer.setAttribute("aria-hidden", "true");
    layer.dataset.draftLinks = "";
    Object.assign(layer.style, {
      position: "absolute",
      display: "none",
      overflow: "hidden",
      pointerEvents: "none",
      userSelect: "none",
      whiteSpace: "pre-wrap",
      overflowWrap: "break-word",
      boxSizing: "border-box",
      borderStyle: "solid",
      borderColor: "transparent",
    });
    layer.append(words);
    host.insertBefore(layer, area);
    let on = false;
    // what the field's own inline style said before the layer took its colour, read afresh each time it is taken (a theme switch rewrites it under us)
    let own = { color: "", caretColor: "" };
    let ink = "";
    // the link colour is read at each paint, so a theme switch needs no new layer
    const linkInk = () => linkColorRef.current;

    const paint = () => {
      const parts = draftParts(area.value);
      const now = hasLink(parts);
      const cs = getComputedStyle(area);
      if (now && area.style.color !== "transparent") {
        // taken on the first address, and again when React set the field's colour anew (a theme switch) while the layer was on
        own = { color: area.style.color, caretColor: area.style.caretColor };
        ink = cs.color;
        const caret = cs.caretColor === "auto" ? ink : cs.caretColor;
        area.style.color = "transparent";
        area.style.caretColor = caret;
        layer.style.display = "block";
      } else if (!now && on) {
        area.style.color = own.color;
        area.style.caretColor = own.caretColor;
        layer.style.display = "none";
      }
      on = now;
      if (!on) return;
      for (const key of SHARED) layer.style[key] = cs[key];
      // a scrollbar takes width from the textarea's lines, so it does from the layer's
      const bar = area.offsetWidth - area.clientWidth - Number.parseFloat(cs.borderLeftWidth) - Number.parseFloat(cs.borderRightWidth);
      layer.style.paddingRight = `${Number.parseFloat(cs.paddingRight) + Math.max(0, bar)}px`;
      layer.style.color = ink;
      layer.style.left = `${area.offsetLeft}px`;
      layer.style.top = `${area.offsetTop}px`;
      layer.style.width = `${area.offsetWidth}px`;
      layer.style.height = `${area.offsetHeight}px`;
      words.replaceChildren(
        ...parts.map((part) => {
          if (!part.link) return document.createTextNode(part.text);
          const span = document.createElement("span");
          span.textContent = part.text;
          span.style.color = linkInk();
          span.style.textDecoration = "underline";
          span.style.textDecorationThickness = "1px";
          span.style.textUnderlineOffset = "2px";
          return span;
        }),
        // a line break at the very end opens a line in a textarea; here it would be dropped without something after it
        document.createTextNode("​"),
      );
      words.style.transform = `translateY(${-area.scrollTop}px)`;
    };

    // a change the draft hears but the field did not announce (a restore, a clear, a push) is written in the field a microtask after it, so this reads after that
    const stop = draft.subscribe(() => queueMicrotask(paint));
    area.addEventListener("input", paint);
    area.addEventListener("scroll", paint);
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(paint);
    resized?.observe(area);
    paint();
    return () => {
      stop();
      area.removeEventListener("input", paint);
      area.removeEventListener("scroll", paint);
      resized?.disconnect();
      if (on) {
        area.style.color = own.color;
        area.style.caretColor = own.caretColor;
      }
      layer.remove();
    };
  }, [field, draft]);
}

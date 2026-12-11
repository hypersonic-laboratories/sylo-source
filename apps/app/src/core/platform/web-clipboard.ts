// A web page's write to the device clipboard that says what happened. The async Clipboard API refuses (NotAllowedError) when the person's tap is too
// old or the page is not focused; the old `execCommand("copy")` then answers false without throwing. A wrapper that treats "did not throw" as "written"
// would show "Copied" over an empty clipboard, so only a resolved `writeText` or a `true` from `execCommand` counts as written.

/** The few parts of a field the fallback touches, so the logic runs (and is tested) without a browser. */
export interface FallbackField {
  value: string;
  readOnly: boolean;
  style: object;
  setAttribute(name: string, value: string): void;
  select(): void;
  setSelectionRange(start: number, end: number): void;
  remove(): void;
}

export interface WebClipboardEnv<F extends FallbackField = FallbackField> {
  /** `navigator.clipboard`, absent in an insecure page or an old browser. */
  readonly clipboard?: { writeText(text: string): Promise<void> } | undefined;
  readonly document: {
    readonly body: { appendChild(node: F): unknown };
    readonly activeElement: { focus(options?: { preventScroll?: boolean }): void } | null;
    createElement(tag: "textarea"): F;
    /** `document.execCommand("copy")`: true only when the browser took the selection. */
    copySelection(): boolean;
  };
}

/** Select `text` in a field nobody sees and ask the browser to copy it; the page's focus is put back after. True only when the browser says it copied. */
function copyThroughSelection<F extends FallbackField>(text: string, doc: WebClipboardEnv<F>["document"]): boolean {
  const before = doc.activeElement;
  const field = doc.createElement("textarea");
  field.value = text;
  field.readOnly = true; // a phone's browser must not raise its keyboard for this
  field.setAttribute("aria-hidden", "true");
  field.setAttribute("tabindex", "-1");
  Object.assign(field.style, { position: "fixed", top: "0", left: "0", width: "1px", height: "1px", opacity: "0", pointerEvents: "none", fontSize: "16px" });
  try {
    doc.body.appendChild(field);
    field.select();
    field.setSelectionRange(0, text.length);
    return doc.copySelection() === true;
  } catch {
    return false;
  } finally {
    field.remove();
    try {
      before?.focus({ preventScroll: true });
    } catch {
      // the field that had focus is gone; nothing to give it back to
    }
  }
}

/**
 * Writes `text` to the clipboard; resolves true only when it was written, false when the browser refused. Call it straight from the person's tap
 * (nothing awaited before it): both the async API and the fallback depend on that tap being recent.
 */
export async function writeTextOnWeb<F extends FallbackField>(text: string, env: WebClipboardEnv<F>): Promise<boolean> {
  if (env.clipboard) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // refused (no recent tap, page not focused) or unavailable: try the selection copy below, which can still succeed while the tap is recent
    }
  }
  return copyThroughSelection(text, env.document);
}

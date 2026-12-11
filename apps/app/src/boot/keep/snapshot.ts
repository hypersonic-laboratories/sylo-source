/**
 * The snapshot the app keeps for the next visit's paint stage (./stage.ts): what `#root` shows now, through the whitelist (./whitelist.ts), with the runtime style
 * sheets it is drawn by. Taken in the app, by the keeper (./keeper.ts), and only for the web's companion login.
 *
 * Never taken: with a dialog or sheet open (their portal is outside `#root` and covers it), or of a page that goes over the limits (./whitelist.ts `LIMITS`, and
 * `PAINT_MAX_BYTES` of JSON). What is left out of it, the whitelist leaves out: form values, passwords, `data-no-paint`, pictures that are not `data:`.
 */
import { PAINT_MAX_BYTES, type PaintSlot, widthClassOf } from "../../core/cache/paint-slot.ts";
import { captureChildren, cleanSheet, type LiveNode, TooBig } from "../paint/whitelist.ts";

/** The sheets in the document's head that are not the app's runtime ones: the static page already holds them when the stage draws (public/index.html). */
const STATIC_SHEETS: ReadonlySet<string> = new Set(["expo-reset", "sylo-shell", "sylo-paint-style"]);

/** What a snapshot needs of the page, so a test needs no browser. */
export interface SnapshotEnv {
  /** `#root`, or null. */
  readonly root: LiveNode | null;
  /** A dialog, sheet or portal is open over the page. */
  readonly hasOverlay: () => boolean;
  /** The text of the page's runtime style sheets (`sheetsText` for the browser's). */
  readonly sheets: () => string;
  /** The `@font-face` of the faces the page draws in. */
  readonly fonts: () => string;
  /** The page's own origin: an address that starts with it is kept as the path it is (a picture, an icon font), any other is not kept (`assetPath`). */
  readonly origin: string;
  readonly width: number;
  readonly scheme: "light" | "dark";
  readonly now: () => number;
  readonly minor: number;
}

const encoder = new TextEncoder();

/** The slot for the page as it is now, or undefined when it should not be kept. */
export function takeSnapshot(env: SnapshotEnv): PaintSlot | undefined {
  if (env.root === null || env.hasOverlay()) {
    return undefined;
  }
  try {
    const tree = captureChildren(env.root, env.origin);
    if (tree.length === 0) {
      return undefined;
    }
    const slot: PaintSlot = {
      v: 1,
      at: env.now(),
      minor: env.minor,
      width: widthClassOf(env.width),
      scheme: env.scheme,
      style: cleanSheet(`${env.fonts()}\n${env.sheets()}`, env.origin),
      tree,
    };
    return encoder.encode(JSON.stringify(slot)).length <= PAINT_MAX_BYTES ? slot : undefined;
  } catch (error) {
    if (error instanceof TooBig) {
      return undefined;
    }
    throw error;
  }
}

/** The runtime style sheets of a document, as CSS text: the rules of every `<style>` that is not a static one of the page. `@import` rules go (`cleanSheet`). */
export function sheetsText(doc: Pick<Document, "styleSheets">): string {
  const out: string[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    const owner = sheet.ownerNode;
    if (!(owner instanceof Element) || owner.tagName !== "STYLE" || STATIC_SHEETS.has(owner.id)) {
      continue;
    }
    try {
      out.push(Array.from(sheet.cssRules, (rule) => rule.cssText).join("\n"));
    } catch {
      // a sheet the browser will not let be read has nothing to keep
    }
  }
  return out.join("\n");
}

/** Whether a dialog or sheet is open over the page: `role=dialog` or `aria-modal` anywhere, which is how a portal's content names itself. */
export function overlayOpen(doc: Pick<Document, "querySelector">): boolean {
  return doc.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"]') !== null;
}

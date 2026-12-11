/**
 * Report an issue's screenshot of the app, drawn from its own page (modern-screenshot: the page's elements painted into a picture), so no
 * screen-share prompt and nothing outside Sylo's window. What it leaves out: anything drawn over the page that isn't the page (a dialog, a
 * menu: `aria-modal`, `role="dialog"`, or `data-no-capture`), so the report's own dialog is never in it and Retake shows the page behind.
 * A JPEG, made smaller until it is under the report's limit (rule 114: 4 MB); null when the page can't be drawn (the report goes without one).
 */
import { t } from "@lingui/core/macro";
import { feedbackLimits } from "@sylo/protocol/api/routes";
import { domToBlob } from "modern-screenshot";
import type { Attachment } from "./support";

export const CAN_CAPTURE = true;

/** Sharpest first (the screen's own density, at most 2×), then smaller and plainer until it fits. */
export const SHOT_TRIES = [
  { scale: 2, quality: 0.86 },
  { scale: 1, quality: 0.82 },
  { scale: 1, quality: 0.6 },
] as const;

const STILL = "*, *::before, *::after { animation: none !important; transition: none !important; }";

/** What a screenshot leaves out: a layer drawn over the page, not the page. */
export function overPage(node: Node): boolean {
  if (!(node instanceof Element)) return false;
  return node.getAttribute("aria-modal") === "true" || node.getAttribute("role") === "dialog" || node.hasAttribute("data-no-capture");
}

export async function captureApp(background: string): Promise<Attachment | null> {
  const page = document.getElementById("root") ?? document.body;
  const density = Math.min(window.devicePixelRatio || 1, 2);
  try {
    for (const each of SHOT_TRIES) {
      const scale = Math.min(each.scale, density);
      const blob = await domToBlob(page, {
        type: "image/jpeg",
        quality: each.quality,
        scale,
        backgroundColor: background,
        timeout: 8000,
        filter: (node) => !overPage(node),
        // a list scrolled down is drawn where it is, not from its top
        features: { restoreScrollPosition: true },
        // the copy carries each element's styles as they are now; an animation in it would start again from its first frame (a layer that has
        // faded out would show), so the picture's copy runs none
        onCreateForeignObjectSvg: (svg) => {
          const still = document.createElementNS("http://www.w3.org/2000/svg", "style");
          still.textContent = STILL;
          svg.insertBefore(still, svg.firstChild);
        },
      });
      if (blob.size > 0 && blob.size <= feedbackLimits.screenshot) {
        return {
          id: `capture-${Date.now()}`,
          uri: URL.createObjectURL(blob),
          name: t`Screenshot of Sylo`,
          kind: "image",
          width: Math.round(page.clientWidth * scale),
          height: Math.round(page.clientHeight * scale),
          bytes: blob.size,
          captured: true,
        };
      }
    }
  } catch {
    // a page that can't be drawn: the report goes without a screenshot, and Take one can try again
  }
  return null;
}

/**
 * Choosing what to attach, on the web: the browser's own file chooser through an <input type=file>. Photos are pictures only; Files is anything;
 * the camera is offered only where a phone's browser opens it from `capture`. Called from the press itself, as a browser only opens a chooser
 * for a click it knows a person made.
 *
 * A page cannot read the library, so there is no photo roll here: the sheet is its three choices.
 */
import { fromFiles } from "./paste";
import type { PickResult, RecentPhoto, RollSource } from "./pick-types";
import type { Picked } from "./staging";

/** Whether there is a camera to open from the page: a phone's browser, not a desktop's. */
export function canCamera(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches && (navigator.maxTouchPoints ?? 0) > 0;
}

/** Whether a page may choose files at all. */
export function canPick(): boolean {
  return typeof document !== "undefined";
}

function choose(options: { accept: string; multiple: boolean; capture?: "environment" }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = options.accept;
    input.multiple = options.multiple;
    if (options.capture) input.setAttribute("capture", options.capture);
    input.style.display = "none";
    document.body.appendChild(input);
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done(Array.from(input.files ?? [])), { once: true });
    // a browser that has no cancel event leaves this open: the next choice makes its own
    input.addEventListener("cancel", () => done([]), { once: true });
    input.click();
  });
}

export async function pickPhotos(limit: number): Promise<PickResult> {
  return fromFiles(await choose({ accept: "image/*", multiple: limit > 1 }));
}

export async function takePhoto(): Promise<PickResult> {
  return fromFiles(await choose({ accept: "image/*", multiple: false, capture: "environment" }));
}

export async function pickFiles(limit: number): Promise<PickResult> {
  return fromFiles(await choose({ accept: "*/*", multiple: limit > 1 }));
}

export const roll: RollSource = {
  available: () => false,
  access: async () => "unavailable",
  ask: async () => "unavailable",
  newest: async () => [],
};

/** Never reached in a page: there is no roll to choose from. */
export function fromRoll(_photos: readonly RecentPhoto[]): Picked[] {
  return [];
}

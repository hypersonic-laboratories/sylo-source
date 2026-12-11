/**
 * A picture opens the way Sylo RS opens it (its MediaLightbox), at every width and everywhere it opens (the main chat, Remote, the composer's chips, a card, the hub): over the
 * whole window on a dimmed backdrop, never docked beside the page in the side panel: it opens in the lightbox as in the main chat.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const lightbox = read("./Lightbox.tsx");
const zoomable = read("../../library/Zoomable.tsx");

describe("the lightbox", () => {
  it("is one Modal over the window at any width: no side panel, no window-width branch", () => {
    expect(lightbox).not.toMatch(/side-panel|SidePanel|useSidePanel/);
    expect(lightbox).toMatch(/<Modal visible transparent animationType="fade"[^>]*onRequestClose=\{onClose\}/);
    expect(lightbox).toContain("const { width, height } = useWindowDimensions();");
  });

  it("dims what is behind it as Sylo RS does (78% black, blurred on the web) and fades it with the pull down", () => {
    expect(lightbox).toContain("const SCRIM = 0.78;");
    expect(lightbox).toMatch(/rgba\(0,0,0,\$\{SCRIM\}\)/);
    expect(lightbox).toContain('backdropFilter: "blur(10px)"');
  });

  it("closes on a tap beside the picture, as on Escape and the close button", () => {
    expect(lightbox).toContain("overlay={{ picture, onBackdrop }}");
    expect(lightbox).toContain("onBackdrop={onClose}");
    expect(zoomable).toContain("scheduleOnRN(overlay.onBackdrop)");
  });

  it("zooms as Sylo RS's does: a tap on the picture, the wheel, up to 6x", () => {
    expect(zoomable).toContain("const OVERLAY_MAX = 6;");
    expect(zoomable).toContain("const SAME_TAP_MS = 320;");
    expect(zoomable).toMatch(/enabled: !!overlay,\s*numberOfTaps: 1/);
    expect(zoomable).toMatch(/enabled: !overlay,\s*numberOfTaps: 2/);
    expect(zoomable).toContain("overlay && Math.abs(e.deltaY) >= 4");
    // a drag that ends on the picture or beside it is no tap
    expect(zoomable).toMatch(/numberOfTaps: 1,[^}]*maxDistance: 10/);
  });

  it("moves between pictures one at a time on the web: the arrow is taken from the browser, and a touch swipe is the pager's and read as it passes", () => {
    // left alone, the browser scrolls the pager by the arrow as well and a third picture is shown for the second
    expect(lightbox).toMatch(/e\.preventDefault\(\);\s*go\(stepIndex/);
    // a touch screen on the web gives a swipe to the pager only while the picture fits, and gives it no momentum end to read the page from
    // the detector's own touchAction is overwritten by each handler it holds as it is enabled (the pan, as it is zoomed): the element says it, after them
    expect(zoomable).toMatch(/el\.style\.touchAction = zoomed \? "none" : "pan-x"/);
    expect(lightbox).toMatch(/scrollEventThrottle=\{WEB \? 32 : undefined\}/);
    expect(lightbox).toMatch(/WEB\s*\? \(e\) => \{\s*const to = pageAt/);
  });

  it("steps its wheel by a fixed 12% a turn, as Sylo RS's does", () => {
    expect(zoomable).toContain("e.deltaY < 0 ? 1.12 : 1 / 1.12");
  });
});

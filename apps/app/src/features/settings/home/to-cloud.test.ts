// The move back's own window, on the computer that leaves: the move in's window the other way. Pod's Move to the cloud opens it in Settings' place,
// while the computer's own sheet asks; it shows each step the merged model gives with what it sent, has left or waits for; it says the window can be
// closed once the computer is no longer needed; a stop before the hand-over offers Try again or staying; and it goes back to Pod at the person's no,
// and to the app a breath after the last tick, or at once where there is no move to show.
import { describe, expect, it } from "vitest";

import { backStepWords, backStuckLine, leaveRefusedLine } from "../../../core/home/copy.ts";
import { MOVING, TO_CLOUD } from "../../onboarding/where/words.ts";
import { BACK_STEPS, type MoveBack, moveBack, pastHead } from "./move-back.ts";
import { SAMPLE_MOVES, sampleMoveBack } from "./move-back-sample.ts";
import { DONE_BREATH_MS, PRESSED, type ToCloudPage, toCloudExit, toCloudPage } from "./to-cloud.ts";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

const MAC = "this Mac";
const WORDS = backStepWords(MAC);

function sample(name: string): MoveBack {
  const move = sampleMoveBack({ leaving: name });
  if (move === undefined) throw new Error(`no sample ${name}`);
  return move;
}

function page(name: string): ToCloudPage {
  return toCloudPage(sample(name), MAC);
}

/** Each step's mark, in order. */
const marks = (shown: ToCloudPage) => shown.steps.map((step) => step.state);
/** The step under way or stopped: the first not done. */
const current = (shown: ToCloudPage) => shown.steps.find((step) => step.state !== "done");

describe("the window while this computer does its part", () => {
  it("opens on the press with the computer's own sheet asking, and asks the person to leave it open, as the move in's does", () => {
    for (const shown of [toCloudPage(PRESSED, MAC), page("confirming"), page("keys")]) {
      expect(shown.title).toBe(TO_CLOUD.title);
      expect(shown.lede).toBe(MOVING.lede);
      expect(marks(shown)).toEqual(["now", "next", "next", "next", "next", "next", "next"]);
      expect(shown.steps[0]?.line).toBe("Checking it's you");
      expect(shown.footer).toBe("none");
    }
    // the press and the sample are one state: the model's first step, nothing under it
    expect(moveBack({ asking: true })).toEqual(PRESSED);
  });

  it("ticks the pause, then packs and uploads with what it sent, then hands over, with no way out while the computer is needed", () => {
    expect(marks(page("pause"))).toEqual(["done", "now", "next", "next", "next", "next", "next"]);
    expect(page("pause").steps[0]?.line).toBe("Checked it's you");
    expect(current(page("pause"))?.line).toBe("Pausing your Sylo on this Mac");
    expect(current(page("upload"))).toEqual({ line: WORDS.upload[0], state: "now", sub: "12 of 40 files · 120 MB of 310 MB" });
    expect(current(page("upload-sealing"))).toEqual({ line: WORDS.upload[0], state: "now", sub: "64 MB sent" });
    expect(current(page("handover"))).toEqual({ line: WORDS.handover[0], state: "now" });
    for (const name of ["pause", "upload-sealing", "upload", "handover"]) {
      expect(page(name).lede, name).toBe(MOVING.lede);
      expect(page(name).footer, name).toBe("none");
    }
  });
});

describe("the window once the cloud has it", () => {
  it("says it can be closed past the hand-over, as the cloud finishes by itself, and offers Close", () => {
    for (const name of ["importing", "retrying", "putting-back", "asked"]) {
      expect(page(name).lede, name).toBe(TO_CLOUD.canClose);
      expect(page(name).footer, name).toBe("close");
      expect(page(name).note, name).toBeUndefined();
    }
    expect(marks(page("importing"))).toEqual(["done", "done", "done", "done", "now", "next", "next"]);
  });

  it("says what is left, a device it waits on, or the servers it tries again, under the step under way", () => {
    expect(current(page("putting-back"))).toEqual({ line: "Putting your things back", state: "now", sub: "312 left" });
    expect(current(page("asked"))?.sub).toBe("Waiting for one of your devices to open your files and connected accounts");
    expect(current(page("retrying"))).toEqual({ line: WORDS.importing[0], state: "now", sub: "Sylo's servers didn't answer. It keeps trying." });
  });

  it("where it can't go on by itself, says what holds it and that nothing is lost, in place of the lede, and can be closed", () => {
    for (const stuck of ["aside", "other", "none", "unreadable"] as const) {
      const shown = page(stuck);
      expect(shown.note, stuck).toBe(backStuckLine(stuck, MAC));
      expect(shown.note, stuck).toMatch(/nothing is lost/i);
      expect(shown.lede, stuck).toBeUndefined();
      expect(shown.footer, stuck).toBe("close");
    }
    // set aside, the cloud keeps trying: its step goes on; an earlier copy, none, or a record it can't read wait on nothing it can do
    expect(current(page("aside"))?.state).toBe("now");
    for (const stuck of ["other", "none", "unreadable"]) expect(marks(page(stuck)), stuck).not.toContain("now");
  });

  it("ends on every step ticked and the cloud's last words, with nothing to press", () => {
    const shown = page("done");
    expect(marks(shown)).toEqual(BACK_STEPS.map(() => "done"));
    expect(shown.steps.at(-1)?.line).toBe("Your Sylo is in the cloud now");
    expect(shown.lede).toBeUndefined();
    expect(shown.footer).toBe("none");
  });

  it("never sits on unpacking for a cloud whose copy stayed whole: once it synced with nothing to tell, it ends as any whole move", () => {
    expect(page("quiet")).toEqual(page("done"));
    expect(toCloudExit({ move: sample("quiet"), declined: false, busy: false, loaded: true })).toEqual({ to: "app", afterMs: DONE_BREATH_MS });
  });
});

describe("the window after a stop before the hand-over", () => {
  it("says why in the title, ticks nothing more, and offers Try again or staying on this computer: nothing moved", () => {
    const shown = page("failed");
    expect(shown.title).toBe(leaveRefusedLine("too_big"));
    expect(shown.lede).toBeUndefined();
    expect(shown.footer).toBe("retry");
    expect(marks(shown)).not.toContain("now");
    expect(TO_CLOUD.stay(MAC)).toBe("Stay on this Mac");
    // any reason the copy doesn't name still says it couldn't move, never a code
    expect(toCloudPage(moveBack({ refused: "unavailable" }) as MoveBack, MAC).title).toBe("Your Sylo couldn't move to the cloud. Try again.");
  });
});

describe("when the window goes by itself", () => {
  const under = (move: MoveBack | undefined, more: Partial<Parameters<typeof toCloudExit>[0]> = {}) =>
    toCloudExit({ move, declined: false, busy: false, loaded: true, ...more });

  it("goes back to Pod at once at the person's no on the computer's sheet, which says nothing: nothing moved", () => {
    expect(under(undefined, { declined: true })).toEqual({ to: "pod", afterMs: 0 });
    expect(under(PRESSED, { declined: true })).toEqual({ to: "pod", afterMs: 0 });
  });

  it("goes back to the app a breath after the last tick once the cloud has it all, and only then", () => {
    for (const name of SAMPLE_MOVES) {
      expect(under(sample(name)), name).toEqual(name === "done" || name === "quiet" ? { to: "app", afterMs: DONE_BREATH_MS } : undefined);
    }
  });

  it("stays while the move goes, stops, or waits on something, until a button says where to", () => {
    for (const name of ["confirming", "upload", "importing", "asked", "aside", "other", "unreadable", "failed"]) {
      expect(under(sample(name), { busy: !pastHead(sample(name)) }), name).toBeUndefined();
    }
  });

  it("goes back to the app at once where there is no move to show, but not before this computer's status was read or while the press is answered", () => {
    expect(under(undefined)).toEqual({ to: "app", afterMs: 0 });
    expect(under(undefined, { loaded: false })).toBeUndefined();
    expect(under(undefined, { busy: true })).toBeUndefined();
  });

  it("is opened in Settings' place by Pod's Move to the cloud, which starts the move, as Pod's move in opens its own", () => {
    const run = read("./use-to-cloud.ts");
    expect(run).toContain("void leaveRun.start();\n  open(TO_CLOUD_HREF as Href);");
    const pod = read("./use-home.ts");
    expect(pod).toContain("const openPlace = useOpenPlace();");
    expect(pod).toContain("const leave = useCallback(() => moveToCloud(openPlace), [openPlace]);");
    expect(read("./use-pod.ts")).toContain("if (route !== null) openPlace(shell, route);");
    const window = read("./MovingToCloud.tsx");
    // Close and the last tick go to the app's own first page, as the move in's window settles, whatever lies under; the person's no and Stay go back to Pod
    expect(window).toContain("router.replace(entryRoute(useOnboarding.getState()) as Href);");
    expect(window).not.toContain("router.back()");
    expect(read("../../onboarding/where/go.ts")).toContain("router.replace(entryRoute(useOnboarding.getState()) as Href);");
    expect(window).toContain('router.replace(settingsPageHref("pod") as Href);');
    expect(window).toContain("onPress={backToPod}");
    expect(window).toContain('<Button label={TO_CLOUD.close} variant="secondary" onPress={backToApp} />');
    expect(window).toContain('<WherePage\n      art="home-cloud"');
    // the move goes on while it shows: no swipe back
    expect(read("../../../app/_layout.tsx")).toContain('<Stack.Screen name="moving-to-cloud" options={{ gestureEnabled: false }} />');
  });
});

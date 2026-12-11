import { describe, expect, it } from "vitest";

import { isOneShotClip } from "./names";
import { afterOneShot, drawn, endLayer, fadeMs, keptOnChange, type Layer, layersFrom, mediaOn, plan, readyLayer, videoDraws } from "./plan";

const idleLoop = { clip: "idle", mode: "loop" } as const;
const clips = (segs: { clip: string }[]) => segs.map((s) => s.clip);

describe("plan: a greeting as the first thing a creature plays", () => {
  it("plays the greeting once, then the state's loop", () => {
    const segs = plan("hedgehog", undefined, "idle", "idle", "greeting");
    expect(segs.map((s) => [s.clip, s.mode])).toEqual([
      ["greeting", "once"],
      ["idle", "loop"],
    ]);
    // it lands on the idle pose the loop starts from: a cut, from the loop's first frame
    expect(segs[1]).toMatchObject({ fade: false, fromStart: true });
  });

  it("goes on into the state it is in, whatever it is", () => {
    expect(clips(plan("hedgehog", undefined, "working", "working", "greeting"))).toEqual(["greeting", "working"]);
    expect(clips(plan("hedgehog", undefined, "happy", "happy", "greeting"))).toEqual(["greeting", "happy"]);
  });

  it("plays nothing it has no clip for", () => {
    expect(clips(plan("hedgehog", undefined, "idle", "idle", "no-such-clip"))).toEqual(["idle"]);
  });
});

describe("afterOneShot: a state change in the middle of a greeting", () => {
  it("goes from the idle pose the greeting ends on, through the hub", () => {
    expect(clips(afterOneShot("hedgehog", "working", "working"))).toEqual(["idle-to-working", "working"]);
    expect(clips(afterOneShot("hedgehog", "sleeping", "sleeping"))).toEqual(["idle-to-sleeping", "sleeping"]);
  });

  it("is the idle loop itself when the state is idle", () => {
    expect(clips(afterOneShot("hedgehog", "idle", "idle"))).toEqual(["idle"]);
  });

  it("is what plan gives from an idle loop, a clip that ends on the same pose", () => {
    expect(afterOneShot("hedgehog", "working", "working")).toEqual(plan("hedgehog", idleLoop, "working", "working", undefined));
  });
});

describe("plan: direct, a pose that changes in the moment the words beside it do", () => {
  const working = { clip: "working", mode: "loop" } as const;

  it("goes straight to the state's loop, with no 2 s walk through the idle hub", () => {
    expect(clips(plan("hedgehog", idleLoop, "working", "working", undefined))).toEqual(["idle-to-working", "working"]);
    expect(clips(plan("hedgehog", idleLoop, "working", "working", undefined, true))).toEqual(["working"]);
    expect(clips(plan("hedgehog", working, "idle", "idle", undefined))).toEqual(["working-to-idle", "idle"]);
    expect(clips(plan("hedgehog", working, "idle", "idle", undefined, true))).toEqual(["idle"]);
  });

  it("starts the loop on its first frame, the pose the walk would have ended on, and fades to it where the platform fades", () => {
    expect(plan("hedgehog", idleLoop, "working", "working", undefined, true)).toEqual([{ clip: "working", mode: "loop", fade: true, fromStart: true }]);
  });

  it("is also the way on from the end of a greeting", () => {
    expect(clips(afterOneShot("hedgehog", "working", "working", true))).toEqual(["working"]);
  });

  it("still shows a still-only state as a still", () => {
    expect(plan("hedgehog", idleLoop, null, "guard", undefined, true)).toEqual([{ clip: "guard", mode: "still", fade: true, fromStart: true }]);
  });
});

describe("keptOnChange: the clip that was playing when a direct pose changes", () => {
  const layer = (id: number): Layer => ({ id, ready: true, clip: "idle", mode: "loop", fade: false });

  it("goes in the frame of the change, so the new pose's still shows with the words rather than behind a fully opaque old clip", () => {
    const ls = [layer(0), layer(1)];
    const kept = keptOnChange(ls, true);
    expect(kept.some(drawn)).toBe(false);
    expect(kept).toEqual([]);
  });

  it("stays, to be covered by the next, where the pose is not tied to words beside it", () => {
    const ls = [layer(0)];
    expect(keptOnChange(ls, false)).toBe(ls);
  });
});

describe("isOneShotClip", () => {
  it("is the waves, the greeting and the reactions, and not a loop or a transition", () => {
    for (const c of ["wave", "greeting", "react-love", "react-cheer"]) expect(isOneShotClip(c)).toBe(true);
    for (const c of ["idle", "idle-to-working", "working-to-idle"]) expect(isOneShotClip(c)).toBe(false);
  });
});

describe("a layer whose clip has ended", () => {
  const layer = (id: number, ready: boolean): Layer => ({ id, ready, clip: "greeting", mode: "once", fade: false });

  it("stops drawing at once, so the black texture Android leaves never shows over the still", () => {
    const ls = [layer(0, true), layer(1, false)];
    expect(drawn(ls[0] as Layer)).toBe(true);
    const after = endLayer(ls, 0);
    expect(drawn(after[0] as Layer)).toBe(false);
    expect(after[1]).toBe(ls[1]);
  });

  it("is not drawn before its first frame either", () => {
    expect(drawn(layer(2, false))).toBe(false);
  });
});

describe("fadeMs", () => {
  const seg = (mode: Layer["mode"], fade: boolean, ended = false) => ({ mode, fade, ended });

  it("fades a layer that asks to, over the given time", () => {
    expect(fadeMs(seg("loop", true), false, 200)).toBe(200);
    expect(fadeMs(seg("once", true), false, 200)).toBe(200);
  });

  it("cuts a layer that does not ask to fade, and one whose clip has ended", () => {
    expect(fadeMs(seg("loop", false), false, 200)).toBe(0);
    expect(fadeMs(seg("once", true, true), false, 200)).toBe(0);
  });

  it("cuts a video on Android, where a fade over its texture view dips to near black, and still fades a still", () => {
    expect(fadeMs(seg("loop", true), true, 200)).toBe(0);
    expect(fadeMs(seg("once", true), true, 200)).toBe(0);
    expect(fadeMs(seg("still", true), true, 200)).toBe(200);
  });
});

describe("videoDraws: where the clips can be shown", () => {
  it("is false only on an Android emulator, whose video draws black", () => {
    expect(videoDraws(true, false)).toBe(false);
  });

  it("plays on a phone and on every other platform, and when the platform can't tell", () => {
    expect(videoDraws(true, true)).toBe(true);
    expect(videoDraws(true, null)).toBe(true);
    expect(videoDraws(false, false)).toBe(true);
    expect(videoDraws(false, true)).toBe(true);
  });
});

describe("mediaOn: the media a platform draws", () => {
  it("is the pill on Android, whatever the release says", () => {
    expect(mediaOn("android", "clear")).toBe("pill");
    expect(mediaOn("android", "pill")).toBe("pill");
  });

  it("is the release's on iOS and on the web", () => {
    expect(mediaOn("ios", "clear")).toBe("clear");
    expect(mediaOn("ios", "pill")).toBe("pill");
    expect(mediaOn("web", "clear")).toBe("clear");
    expect(mediaOn("web", "pill")).toBe("pill");
  });
});

describe("layers: a change that changes nothing is the same list (the sequence draws again only for a layer that moved)", () => {
  const a: Layer = { clip: "idle", mode: "loop", fade: false, id: 0, ready: true };
  const b: Layer = { clip: "working", mode: "loop", fade: true, id: 1, ready: false };

  it("readyLayer keeps the list when the layer is ready already or is not there", () => {
    const layers = [a, b];
    expect(readyLayer(layers, 0)).toBe(layers);
    expect(readyLayer(layers, 9)).toBe(layers);
    const ready = readyLayer(layers, 1);
    expect(ready).not.toBe(layers);
    expect(ready[1]).toMatchObject({ id: 1, ready: true });
    // the layer that did not change is the same object
    expect(ready[0]).toBe(a);
    expect(readyLayer(ready, 1)).toBe(ready);
  });

  it("layersFrom keeps the list when none is under the layer", () => {
    const layers = [a, b];
    expect(layersFrom(layers, 0)).toBe(layers);
    expect(layersFrom(layers, 1)).toEqual([b]);
  });

  it("endLayer keeps the list when the layer ended already or is not there", () => {
    const ended = endLayer([a, b], 1);
    expect(ended[1]).toMatchObject({ ended: true });
    expect(endLayer(ended, 1)).toBe(ended);
    expect(endLayer(ended, 9)).toBe(ended);
  });

  it("a header face with no layers stays with none when its state changes", () => {
    const none: Layer[] = [];
    expect(keptOnChange(none, true)).toBe(none);
    expect(keptOnChange([a], true)).toEqual([]);
  });
});

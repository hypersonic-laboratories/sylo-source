/**
 * The name pill is always on the bar's middle. ChatHeader once moved it into the gap between unequal
 * clusters of buttons (`pocket`, a start and an end margin on the pill), so beside a crowded end it sat off the middle; and with the bust hidden its height came
 * from its own padding, not the circles' size. It now moves only where the middle has no readable room for it (a phone's crowded end reaches the middle: avatar-size.ts
 * `pillPlace`), into the free gap, never under a circle. Source guards that fail if the pocket or an offset on a centred pill comes back (the browser check is ./header-pill.render.test.ts).
 */
import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

const header = readFileSync(new URL("./ChatHeader.tsx", import.meta.url), "utf8");
/** The code, without its comments (a comment may say what was removed). */
const code = header.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("ChatHeader's name pill is on the bar's middle", () => {
  it("has no pocket, and the pill carries a start and end margin only where there is no readable room on the middle (inGap)", () => {
    expect(code).not.toMatch(/pocket/i);
    expect(code).not.toMatch(/pinched/);
    expect(code).not.toMatch(/marginLeft|marginRight/);
    // the one place a margin is set: the gap, taken from `pillPlace`'s gap mode and nothing else
    expect(code.match(/marginStart|marginEnd/g)).toHaveLength(2);
    expect(code).toMatch(/inGap \? \{ alignSelf: "stretch", marginStart: inGap\.start, marginEnd: inGap\.end \} : null/);
    expect(code.match(/alignSelf: "stretch"/g)).toHaveLength(1);
    expect(code).toMatch(/const inGap = place\?\.mode === "gap" \? \{ start: place\.start, end: place\.end \} : null;/);
  });

  it("places the pill with pillPlace (symmetric room, the gap only without a readable one) when the bust is hidden", () => {
    expect(code).toMatch(/const place = geo\.bust === null \? pillPlace\(sides\.bar, leadW, trail\.length > 0 \? sides\.trail : 0, PILL_PAD\.maxW\) : null;/);
    expect(code).toMatch(/const pillMax = place \? place\.maxW : fit\.pillMax;/);
  });

  it("is the circles' height with the bust hidden: the glass is stretched to the geometry's pillMinH and the name padded to stay on its middle", () => {
    expect(code).toMatch(/minH=\{geo\.pillMinH\}/);
    expect(code).toMatch(/pillSize\(m, open, \{ \.\.\.PILL_PAD, maxW, minH \}\)/);
    expect(code).toMatch(/pillPadV\(m\?\.nameH \|\| PILL_NAME_H, \{ v: PILL_PAD\.v, minH \}\)/);
    // and starts at the circles' top
    expect(code).toMatch(/top=\{geo\.pillTop\}/);
  });
});

describe("ChatHeader's avatar", () => {
  // tapping the avatar opened the running task instead of Your Sylo (the pill's words named a task)
  it("always opens Your Sylo, whatever the pill names: only the pill goes to a need or a running task", () => {
    const bust = code.slice(code.indexOf("geo.bust === null ? null : ("), code.indexOf("<Pill"));
    expect(bust).toMatch(/onPress=\{\(\) => openYourSylo\(\)\}/);
    expect(bust).not.toMatch(/onPress=\{press\}/);
    expect(bust).not.toMatch(/goToNeed|taskHref/);
  });
});

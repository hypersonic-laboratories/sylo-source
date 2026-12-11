import { createElement } from "react";
import { beforeEach, describe, expect, test } from "vitest";

import { hookRoot } from "../../fx/test-hook-root";
import type { Extent } from "./reaction-chip";
import { clearFeet, endsIn, extentIn, footOf, setFoot, useExtent } from "./row-foot";

beforeEach(() => clearFeet());

describe("what ends each row", () => {
  test("is kept by the row's id, and unknown for a row never laid out", () => {
    setFoot("p:1", { left: 210, right: 370, width: 370 });
    setFoot("s:1", "wide");
    expect(footOf("p:1")).toEqual({ left: 210, right: 370, width: 370 });
    expect(footOf("s:1")).toBe("wide");
    expect(footOf("p:2")).toBeUndefined();
    expect(footOf(null)).toBeUndefined();
  });

  test("the oldest written are let go first, and writing one again keeps it", () => {
    for (let i = 0; i < 600; i++) setFoot(`p:${i}`, "wide");
    setFoot("p:0", { left: 1, right: 2, width: 3 });
    setFoot("p:600", "wide");
    expect(footOf("p:0")).toEqual({ left: 1, right: 2, width: 3 });
    expect(footOf("p:1")).toBeUndefined();
    expect(footOf("p:2")).toBe("wide");
  });
});

describe("reading the layout", () => {
  test("a bubble across its row, from the row's left edge", () => {
    expect(extentIn({ offsetWidth: 370 }, { offsetLeft: 210, offsetWidth: 160 })).toEqual({ left: 210, right: 370, width: 370 });
  });

  test("nothing where the platform can't say, or before there is a layout", () => {
    expect(extentIn(null, null)).toBeNull();
    expect(extentIn({}, { offsetLeft: 0, offsetWidth: 10 })).toBeNull();
    expect(extentIn({ offsetWidth: 0 }, { offsetLeft: 0, offsetWidth: 0 })).toBeNull();
  });

  test("a view ends its parent when nothing is laid out under it", () => {
    expect(endsIn({ offsetHeight: 100 }, { offsetTop: 60, offsetHeight: 40 })).toBe(true);
    expect(endsIn({ offsetHeight: 140 }, { offsetTop: 60, offsetHeight: 40 })).toBe(false);
    expect(endsIn(null, { offsetTop: 0, offsetHeight: 40 })).toBe(false);
  });
});

describe("a row's own extent", () => {
  const row = { current: { offsetWidth: 370 } };
  const bubble = { current: { offsetLeft: 210, offsetWidth: 160 } };
  const read: Extent = { left: 210, right: 370, width: 370 };

  /** One row: how many times it drew, what it was told, and the hook's three values as of its last draw. */
  function mount(track: boolean) {
    const log = { draws: 0, told: [] as (Extent | null)[], own: undefined as Extent | null | undefined, measure: () => {}, seen: undefined as unknown };
    const Probe = ({ tracked }: { tracked: boolean }) => {
      log.draws += 1;
      const [own, measure, seen] = useExtent(row, bubble, (extent) => log.told.push(extent), tracked);
      log.own = own;
      log.measure = measure;
      log.seen = seen;
      return null;
    };
    const root = hookRoot();
    root.render(createElement(Probe, { tracked: track }));
    return { log, root, set: (tracked: boolean) => root.render(createElement(Probe, { tracked })) };
  }

  test("a row with no reaction tells its foot and draws once: the extent is not its state", () => {
    const { log } = mount(false);
    expect(log.draws).toBe(1);
    expect(log.told).toEqual([read]);
    expect(log.own).toBeUndefined();
    expect((log.seen as { current: unknown }).current).toEqual(read);
  });

  test("a later layout of that row is told too, still with no draw", () => {
    const { log } = mount(false);
    bubble.current = { offsetLeft: 150, offsetWidth: 220 };
    log.measure();
    bubble.current = { offsetLeft: 210, offsetWidth: 160 };
    expect(log.told).toEqual([read, { left: 150, right: 370, width: 370 }]);
    expect(log.draws).toBe(1);
  });

  test("a row that has a reaction as it mounts keeps its extent for the chip, as before", () => {
    const { log } = mount(true);
    expect(log.own).toEqual(read);
    expect(log.draws).toBe(2);
  });

  test("a row whose reaction comes later reads its extent in that commit, and no sooner", () => {
    const { log, set } = mount(false);
    expect(log.own).toBeUndefined();
    set(true);
    expect(log.own).toEqual(read);
    expect(log.told).toEqual([read, read]);
  });
});

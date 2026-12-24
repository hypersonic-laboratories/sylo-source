// When a device may release the `peers` secret (the people spec, rule 67), at the edges of each bound.
import { describe, expect, it } from "vitest";
import { ACT_MS, ACT_RELEASES, ACTS_WINDOW_MS, AppFront, alertTapped, PeersReleases, RELEASE_EVERY_MS, readPeersTimes } from "./peers-release.ts";

const NOW = Date.UTC(2026, 11, 22, 9);

describe("a release that sends", () => {
  it("is made at once for the newest act of the last ten minutes, once, and otherwise once in ten minutes", () => {
    const releases = new PeersReleases();
    expect(releases.take("send", NOW)).toBeDefined();
    expect(releases.take("send", NOW + 1)).toBeUndefined();
    releases.acted(NOW + 2);
    releases.acted(NOW + 3);
    expect(releases.take("send", NOW + 4)).toBeDefined();
    // two messages were good for one
    expect(releases.take("send", NOW + 5)).toBeUndefined();
    expect(releases.dueAt("send", NOW + 5)).toBe(NOW + 4 + RELEASE_EVERY_MS);
    expect(releases.take("send", NOW + 3 + RELEASE_EVERY_MS)).toBeUndefined();
    expect(releases.take("send", NOW + 4 + RELEASE_EVERY_MS)).toBeDefined();
  });

  it("takes an act for ten minutes and no longer", () => {
    for (const [after, good] of [
      [ACT_MS, true],
      [ACT_MS + 1, false],
    ] as const) {
      const releases = new PeersReleases();
      releases.restore({ send: NOW });
      releases.acted(NOW + 1);
      // the ten minutes since the last release are over by then too, so what is asked is whether the act was the reason
      const taken = releases.take("send", NOW + 1 + after);
      expect(taken?.times.acts ?? []).toHaveLength(good ? 1 : 0);
    }
  });

  it("is made for acts at most ten times in any hour, then as with none", () => {
    const releases = new PeersReleases();
    for (let each = 0; each < ACT_RELEASES; each += 1) {
      releases.acted(NOW + each * 10);
      expect(releases.take("send", NOW + each * 10 + 1)).toBeDefined();
    }
    releases.acted(NOW + 1000);
    expect(releases.take("send", NOW + 1001)).toBeUndefined();
    expect(releases.take("send", NOW + 91 + RELEASE_EVERY_MS)).toBeDefined();
    releases.acted(NOW + ACTS_WINDOW_MS);
    expect(releases.take("send", NOW + ACTS_WINDOW_MS)).toBeDefined();
  });
});

describe("a release that opens", () => {
  it("is made once for each time the app comes to the front, and otherwise once in ten minutes, whatever was sent", () => {
    const releases = new PeersReleases();
    releases.front(true);
    expect(releases.take("open", NOW)).toBeDefined();
    releases.acted(NOW + 1);
    expect(releases.take("open", NOW + 2)).toBeUndefined();
    releases.front(false);
    expect(releases.take("open", NOW + 3)).toBeUndefined();
    releases.front(true);
    expect(releases.take("open", NOW + 4)).toBeDefined();
    expect(releases.take("open", NOW + 5)).toBeUndefined();
    expect(releases.take("open", NOW + 4 + RELEASE_EVERY_MS)).toBeDefined();
    expect(releases.take("send", NOW + 5 + RELEASE_EVERY_MS)).toBeDefined();
  });
});

describe("the app in front", () => {
  it("is one coming to the front however often it is said, and leaving and returning is another", () => {
    const releases = new PeersReleases();
    releases.front(true);
    expect(releases.take("open", NOW)).toBeDefined();
    releases.front(true);
    expect(releases.take("open", NOW + 1)).toBeUndefined();
    releases.front(false);
    releases.front(true);
    releases.front(true);
    expect(releases.take("open", NOW + 2)).toBeDefined();
    expect(releases.take("open", NOW + 3)).toBeUndefined();
  });

  it("is the app's, not one device object's: another made meanwhile finds that coming to the front used", () => {
    const front = new AppFront();
    const first = new PeersReleases(front);
    first.front(true);
    const taken = first.take("open", NOW);
    const second = new PeersReleases(front);
    second.restore(taken?.times ?? {});
    second.front(true);
    expect(second.take("open", NOW + 1)).toBeUndefined();
  });

  it("gives nothing back to an app that left meanwhile", () => {
    const releases = new PeersReleases();
    releases.restore({ open: NOW });
    releases.front(true);
    const taken = releases.take("open", NOW + 1);
    releases.front(false);
    taken?.giveBack();
    expect(releases.take("open", NOW + 2)).toBeUndefined();
  });
});

describe("a tapped alert for another person's item", () => {
  it("is good for one release that opens, beside the coming to the front it brings, and for none that sends", () => {
    const front = new AppFront();
    const releases = new PeersReleases(front);
    releases.restore({ open: NOW, send: NOW });
    // the tap is heard before the app says it is in front, as at a launch
    front.tapped();
    front.tapped();
    releases.front(true);
    expect(releases.take("send", NOW + 1)).toBeUndefined();
    expect(releases.take("open", NOW + 1)).toBeDefined();
    expect(releases.take("open", NOW + 2)).toBeDefined();
    expect(releases.take("open", NOW + 3)).toBeUndefined();
    front.tapped();
    const taken = releases.take("open", NOW + 4);
    taken?.giveBack();
    expect(releases.take("open", NOW + 5)).toBeDefined();
    expect(releases.take("open", NOW + 6)).toBeUndefined();
  });

  it("is over once the app left the front, used or given back or not", () => {
    const front = new AppFront();
    const releases = new PeersReleases(front);
    releases.restore({ open: NOW });
    releases.front(true);
    releases.take("open", NOW + 1);
    front.tapped();
    const taken = releases.take("open", NOW + 2);
    front.tapped();
    releases.front(false);
    taken?.giveBack();
    expect(releases.take("open", NOW + 3)).toBeUndefined();
  });

  it("has what waits asked for again at once, and any other notification's tap nothing", () => {
    const front = new AppFront();
    let asked = 0;
    const answers = () => {
      asked += 1;
    };
    for (const kind of ["message", "card", "task", "login", "ask", undefined]) {
      alertTapped(kind, answers, front);
    }
    expect([asked, front.use()]).toEqual([0, undefined]);
    alertTapped("people", answers, front);
    expect([asked, front.use()]).toEqual([1, "tap"]);
  });
});

describe("a release not made", () => {
  it("is given back, with the act or the coming to the front it used", () => {
    const releases = new PeersReleases();
    releases.restore({ send: NOW, open: NOW });
    releases.acted(NOW + 1);
    releases.front(true);
    releases.take("send", NOW + 2)?.giveBack();
    releases.take("open", NOW + 2)?.giveBack();
    expect(releases.take("send", NOW + 3)).toBeDefined();
    expect(releases.take("open", NOW + 3)).toBeDefined();
  });

  it("is none for a reason that is no reason", () => {
    const releases = new PeersReleases();
    releases.acted(NOW);
    releases.front(true);
    expect(releases.take(undefined, NOW)).toBeUndefined();
    expect(releases.take("use" as "send", NOW)).toBeUndefined();
  });
});

describe("the times a device kept", () => {
  it("are read back as they were, a time ahead of the clock counting from now", () => {
    const kept = { send: NOW - 5, open: NOW + 9, act: NOW - 6, acts: [NOW - 5, NOW + 1] };
    expect(readPeersTimes(JSON.stringify(kept), NOW)).toEqual({ send: NOW - 5, open: NOW, act: NOW - 6, acts: [NOW - 5, NOW] });
  });

  it("read as none where they are none, and one number of an earlier build as both", () => {
    for (const text of [undefined, "", "{", "[]", "true", '{"send":"x"}']) {
      expect(readPeersTimes(text, NOW)).toEqual({});
    }
    expect(readPeersTimes(String(NOW - 5), NOW)).toEqual({ send: NOW - 5, open: NOW - 5 });
  });
});

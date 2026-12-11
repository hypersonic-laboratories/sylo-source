import { describe, expect, it } from "vitest";
import { PageMoves, placeOf, SETTLE_MS, signatureOf } from "./page-moves.ts";

/** A clock and timers the test turns by hand. */
function rig(options: { holds?: (urls: readonly string[]) => boolean; quiet?: () => number } = {}) {
  let now = 10_000;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const told: { window: string; ago: number }[] = [];
  const moves = new PageMoves({
    moved: (window, ago) => told.push({ window, ago }),
    now: () => now,
    ...options,
    later: (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const advance = (ms: number): void => {
    now += ms;
    for (const timer of timers.filter((each) => each.live && each.at <= now)) {
      timer.live = false;
      timer.run();
    }
  };
  return { moves, told, advance };
}

describe("a window's page moving on", () => {
  it("keeps only the origin and path of a web page, so nothing of a query, a fragment or a login leaves", () => {
    expect(placeOf("https://shop.example.com/a/b?q=1#top")).toBe("https://shop.example.com/a/b");
    expect(placeOf("about:blank")).toBe("about:");
    expect(placeOf("not a url")).toBe("");
    expect(signatureOf(["https://b.example/x", "https://a.example/y?q=1"])).toBe(signatureOf(["https://a.example/y", "https://b.example/x"]));
  });

  it("takes the first look as the baseline and says nothing of it", () => {
    const { moves, told, advance } = rig();
    moves.changed("w1", ["https://accounts.example.com/signin"]);
    advance(60_000);
    expect(told).toEqual([]);
  });

  it("says the page moved once it stood still on its new address, and how long ago it settled", () => {
    const { moves, told, advance } = rig();
    moves.changed("w1", ["https://accounts.example.com/signin"]);
    advance(1000);
    moves.changed("w1", ["https://app.example.com/home"]);
    advance(SETTLE_MS - 1);
    expect(told).toEqual([]);
    advance(1);
    expect(told).toEqual([{ window: "w1", ago: SETTLE_MS }]);
  });

  it("waits out a redirect chain and says nothing for a page that came back to where it was", () => {
    const { moves, told, advance } = rig();
    moves.changed("w1", ["https://accounts.example.com/signin"]);
    moves.changed("w1", ["https://accounts.example.com/busy"]);
    advance(SETTLE_MS - 100);
    moves.changed("w1", ["https://accounts.example.com/signin"]);
    advance(60_000);
    expect(told).toEqual([]);
    moves.changed("w1", ["https://a.example/1"]);
    advance(SETTLE_MS - 100);
    moves.changed("w1", ["https://a.example/2"]);
    advance(SETTLE_MS);
    expect(told).toHaveLength(1);
  });

  it("counts a pop-up opening and a tab closing as the page moving", () => {
    const { moves, told, advance } = rig();
    moves.changed("w1", ["https://shop.example/pay"]);
    moves.changed("w1", ["https://shop.example/pay", "https://accounts.example.com/popup"]);
    advance(SETTLE_MS);
    moves.changed("w1", ["https://shop.example/pay"]);
    advance(SETTLE_MS);
    expect(told).toHaveLength(2);
  });

  it("does not mix up windows, and lets go of a window that is gone", () => {
    const { moves, told, advance } = rig();
    moves.changed("w1", ["https://a.example/"]);
    moves.changed("w2", ["https://b.example/"]);
    moves.changed("w2", ["https://b.example/next"]);
    moves.forget("w1");
    advance(SETTLE_MS);
    expect(told.map((each) => each.window)).toEqual(["w2"]);
    moves.stop();
  });

  describe("a step inside a sign-in", () => {
    const person = (urls: readonly string[]): boolean => urls.some((url) => url.includes("accounts.example.com"));

    it("is not the end of the hand-over: a chooser to a consent screen, an identifier to a password, tells nothing", () => {
      const { moves, told, advance } = rig({ holds: person });
      moves.changed("w1", ["https://accounts.example.com/chooser"]);
      advance(1000);
      moves.changed("w1", ["https://accounts.example.com/consent"]);
      advance(SETTLE_MS * 4);
      moves.changed("w1", ["https://accounts.example.com/password"]);
      advance(SETTLE_MS * 4);
      expect(told).toEqual([]);
    });

    it("is told when the page leaves the sign-in, measured from where it stood still, and once", () => {
      const { moves, told, advance } = rig({ holds: person });
      moves.changed("w1", ["https://accounts.example.com/chooser"]);
      moves.changed("w1", ["https://accounts.example.com/consent"]);
      advance(SETTLE_MS * 4);
      moves.changed("w1", ["https://shop.example.com/home"]);
      advance(SETTLE_MS);
      expect(told).toEqual([{ window: "w1", ago: SETTLE_MS }]);
      advance(60_000);
      expect(told).toHaveLength(1);
    });

    it("does not count a pop-up of the sign-in as the end, but its closing is", () => {
      const { moves, told, advance } = rig({ holds: person });
      moves.changed("w1", ["https://shop.example.com/login"]);
      moves.changed("w1", ["https://shop.example.com/login", "https://accounts.example.com/chooser"]);
      advance(SETTLE_MS * 2);
      expect(told).toEqual([]);
      moves.changed("w1", ["https://shop.example.com/home"]);
      advance(SETTLE_MS);
      expect(told).toHaveLength(1);
    });

    it("reads the addresses as they are when it asks, a query included (an OAuth page is told by its query)", () => {
      const asked: (readonly string[])[] = [];
      const { moves, told, advance } = rig({
        holds: (urls) => {
          asked.push(urls);
          return urls.some((url) => url.includes("client_id="));
        },
      });
      moves.changed("w1", ["https://shop.example.com/login"]);
      moves.changed("w1", ["https://accounts.example.com/auth"]);
      // the same place, now with the query that makes it a grant page
      moves.changed("w1", ["https://accounts.example.com/auth?client_id=a&response_type=code"]);
      advance(SETTLE_MS);
      expect(told).toEqual([]);
      expect(asked.at(-1)).toEqual(["https://accounts.example.com/auth?client_id=a&response_type=code"]);
    });
  });

  describe("the person's hands on the view", () => {
    it("holds a settled move until they are off it, and tells the age from when the page settled", () => {
      let wait = 3000;
      const { moves, told, advance } = rig({ quiet: () => wait });
      moves.changed("w1", ["https://a.example/x"]);
      moves.changed("w1", ["https://a.example/y"]);
      advance(SETTLE_MS);
      expect(told).toEqual([]);
      wait = 0;
      advance(2999);
      expect(told).toEqual([]);
      advance(1);
      expect(told).toEqual([{ window: "w1", ago: SETTLE_MS + 3000 }]);
    });

    it("asks again at the end of the wait, and waits again if they touched the view meanwhile", () => {
      const waits = [2000, 1000, 0];
      const { moves, told, advance } = rig({ quiet: () => waits.shift() ?? 0 });
      moves.changed("w1", ["https://a.example/x"]);
      moves.changed("w1", ["https://a.example/y"]);
      advance(SETTLE_MS);
      advance(2000);
      expect(told).toEqual([]);
      advance(1000);
      expect(told).toHaveLength(1);
    });

    it("looks at the page again when the wait ends: a move that became a step inside a sign-in while it waited is not told", () => {
      let wait = 4000;
      const { moves, told, advance } = rig({ quiet: () => wait, holds: (urls) => urls.some((url) => url.includes("accounts.example.com")) });
      moves.changed("w1", ["https://accounts.example.com/chooser"]);
      moves.changed("w1", ["https://shop.example.com/home"]);
      advance(SETTLE_MS);
      // (the chooser settled on the site, and they are still tapping: the site goes on to a sign-in of its own provider before the wait ends)
      moves.changed("w1", ["https://accounts.example.com/consent"]);
      wait = 0;
      advance(SETTLE_MS + 60_000);
      expect(told).toEqual([]);
    });

    it("asks `holds` again at the moment it would tell, with the addresses as they are then (the same place gaining the query of a grant page while it waited)", () => {
      let wait = 4000;
      const { moves, told, advance } = rig({ quiet: () => wait, holds: (urls) => urls.some((url) => url.includes("client_id=")) });
      moves.changed("w1", ["https://shop.example.com/login"]);
      moves.changed("w1", ["https://accounts.example.com/auth"]);
      advance(SETTLE_MS);
      moves.changed("w1", ["https://accounts.example.com/auth?client_id=a&response_type=code"]);
      wait = 0;
      advance(4000);
      expect(told).toEqual([]);
    });

    it("tells nothing for a page that came back to where it was while it waited", () => {
      const { moves, told, advance } = rig({ quiet: () => 5000 });
      moves.changed("w1", ["https://a.example/x"]);
      moves.changed("w1", ["https://a.example/y"]);
      advance(SETTLE_MS);
      moves.changed("w1", ["https://a.example/x"]);
      advance(60_000);
      expect(told).toEqual([]);
    });
  });
});

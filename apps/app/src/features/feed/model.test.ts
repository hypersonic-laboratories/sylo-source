import type { FeedWirePost } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";

import {
  blockOf,
  CONNECT_GRACE_MS,
  cardReadable,
  deletedWords,
  deviceBlocked,
  phaseOf,
  retryable,
  rowOf,
  standingNote,
  stillConnecting,
  updateNotice,
} from "./model";
import { JUST_UPDATED, NOTHING_NEW, REFRESH_TIMED_OUT, stateWords } from "./words";

const post = (over: Partial<FeedWirePost> = {}): FeedWirePost => ({
  id: "01J9ZZZZZZZZZZZZZZZZZZZZZZ",
  edition: { id: "e1", kind: "daily", localDate: "2026-10-16" },
  topic: { label: "Rail", icon: "transport" },
  title: "A quiet week for trains",
  body: "Fewer delays than usual, and www.example.com/x stays plain text.",
  sources: [
    { url: "https://www.example.com/a", title: "apple.com", site: "apple.com" },
    { url: "javascript:alert(1)", title: "x", site: "x" },
  ],
  media: [],
  why: { text: "You asked about trains.", basis: [{ kind: "brief" }] },
  createdAt: "2026-10-16T07:04:00.000Z",
  ...over,
});

describe("a connection that is still being made", () => {
  it("is the loading skeleton, not an offline page, while the first connection is on its way (a cold open, a slow network)", () => {
    for (const status of ["offline", "locked"] as const) {
      expect(phaseOf({ status, posts: [], generating: false }, undefined, true)).toBe("loading");
      // once it has had its chance, or the device is offline, the page says so
      expect(phaseOf({ status, posts: [], generating: false }, undefined, false)).toBe(status);
    }
  });

  it("calls it offline when the browser says the device is, at once, and otherwise only after the grace", () => {
    expect(stillConnecting(undefined, 0)).toBe(true);
    expect(stillConnecting(true, CONNECT_GRACE_MS - 1)).toBe(true);
    expect(stillConnecting(true, CONNECT_GRACE_MS)).toBe(false);
    expect(stillConnecting(undefined, CONNECT_GRACE_MS)).toBe(false);
    expect(stillConnecting(false, 0)).toBe(false);
  });

  it("changes nothing for posts held (they stay on screen), nor for the other states", () => {
    expect(phaseOf({ status: "offline", posts: [post()], generating: false }, undefined, true)).toBe("ready");
    expect(phaseOf({ status: "busy", posts: [], generating: false }, undefined, true)).toBe("busy");
    expect(phaseOf({ status: "unavailable", posts: [], generating: false }, undefined, true)).toBe("unavailable");
  });
});

describe("a phone that is not set up, and a list refused for now", () => {
  const live = { ended: false, outdated: false };
  const SCREEN_LOCK = "Set a screen lock on this phone (a passcode, PIN or pattern), then open the app again to finish setting it up.";

  it("says what to do for a phone that is not set up, in the chat's own words, not that it can't reach your Sylo", () => {
    expect(blockOf("offline", { ...live, setup: SCREEN_LOCK })).toBe("setup");
    expect(standingNote("setup", true, SCREEN_LOCK)).toBe(SCREEN_LOCK);
    expect(phaseOf({ status: "offline", posts: [], generating: false }, "setup")).toBe("ended");
    expect(stateWords("ended", "Sylo", SCREEN_LOCK)?.lede).toBe(SCREEN_LOCK);
    expect(stateWords("ended", "Sylo")?.lede).toContain("can't reach your Sylo");
  });

  it("treats the refused list (the edge's rate limit) as recoverable: the device is not blocked, so Customize and the pull stay", () => {
    expect(deviceBlocked(blockOf("busy", live))).toBe(false);
    for (const link of [
      { ended: true, outdated: false },
      { ended: false, outdated: true },
      { ended: false, outdated: false, setup: "x" },
    ]) {
      expect(deviceBlocked(blockOf("ready", link))).toBe(true);
    }
    expect(deviceBlocked(undefined)).toBe(false);
  });
});

describe("a feed that will not mend itself", () => {
  const live = { ended: false, outdated: false };

  it("is told apart from a connection's blip: only a refused list, an ended login or an old app is a block", () => {
    for (const status of ["offline", "locked", "stale", "ready", "loading", "idle", "unavailable"] as const) expect(blockOf(status, live)).toBeUndefined();
    expect(blockOf("busy", live)).toBe("refused");
    expect(blockOf("offline", { ended: true, outdated: false })).toBe("ended");
    expect(blockOf("ready", { ended: false, outdated: true })).toBe("outdated");
    // an ended login wins over the list's own state
    expect(blockOf("busy", { ended: true, outdated: true })).toBe("ended");
  });

  it("says nothing over posts while the failure is a blip, and one calm line when it is not", () => {
    expect(standingNote(blockOf("offline", live), true)).toBeNull();
    expect(standingNote(blockOf("locked", live), true)).toBeNull();
    for (const block of ["refused", "ended", "outdated"] as const) {
      const line = standingNote(block, true);
      expect(line).not.toBeNull();
      expect(line?.split("\n")).toHaveLength(1);
      // the proper page speaks where nothing is held, so no line there
      expect(standingNote(block, false)).toBeNull();
    }
  });

  it("keeps held posts on screen but not as current: refused stays ready (with its line), ended too", () => {
    expect(phaseOf({ status: "busy", posts: [post()], generating: false }, "refused")).toBe("ready");
    expect(phaseOf({ status: "offline", posts: [post()], generating: false }, "ended")).toBe("ready");
  });

  it("shows the proper page when nothing is held: Couldn't load for a refused list, an ended page for a login that is over", () => {
    expect(phaseOf({ status: "busy", posts: [], generating: false }, "refused")).toBe("busy");
    expect(phaseOf({ status: "offline", posts: [], generating: false }, "ended")).toBe("ended");
    expect(phaseOf({ status: "offline", posts: [], generating: false }, "outdated")).toBe("ended");
    expect(stateWords("ended", "Sylo")?.title).toBeTruthy();
    expect(stateWords("busy", "Sylo")?.action).toBe("Try again");
  });
});

describe("the phase of a held feed", () => {
  it("is the reason the list can't be read, when it can't and there is nothing to show", () => {
    for (const status of ["offline", "unavailable", "locked", "busy"] as const) {
      expect(phaseOf({ status, posts: [], generating: false })).toBe(status);
    }
  });

  it("keeps the posts on screen through a dropped connection: offline, locked and busy never replace what is held", () => {
    for (const status of ["offline", "locked", "busy", "idle", "loading"] as const) {
      expect(phaseOf({ status, posts: [post()], generating: false })).toBe("ready");
    }
  });

  it("lets an unavailable feed win, as its held posts go with it", () => {
    expect(phaseOf({ status: "unavailable", posts: [post()], generating: false })).toBe("unavailable");
  });

  it("is loading before the first page and while a list with nothing held is on its way", () => {
    expect(phaseOf({ status: "idle", posts: [], generating: false })).toBe("loading");
    expect(phaseOf({ status: "loading", posts: [], generating: false })).toBe("loading");
    expect(phaseOf({ status: "stale", posts: [], generating: false })).toBe("loading");
  });

  it("is empty only once the list is current and holds nothing", () => {
    expect(phaseOf({ status: "ready", posts: [], generating: false })).toBe("empty");
  });

  it("keeps the posts held on screen while a fresh list is on its way", () => {
    expect(phaseOf({ status: "stale", posts: [post()], generating: false })).toBe("ready");
    expect(phaseOf({ status: "ready", posts: [post()], generating: true })).toBe("ready");
  });
});

describe("a post's row", () => {
  it("holds the words exactly, the icon the app has, the time in ms and the chips by stored address only", () => {
    const row = rowOf(post());
    expect(row.body).toBe("Fewer delays than usual, and www.example.com/x stays plain text.");
    expect(row.icon).toBe("transport");
    expect(row.at).toBe(Date.parse("2026-10-16T07:04:00.000Z"));
    expect(row.sources).toEqual([{ site: "example.com", url: "https://www.example.com/a" }]);
  });

  it("offers thumbs on a post picked from the web, and on no other: not a getting-started post, one asked for, or the inbox brief", () => {
    const edition = (kind: "daily" | "refresh" | "brief" | "asked" | "intro") => ({ id: "e-2026-10-16-1", kind, localDate: "2026-10-16" });
    expect([rowOf(post()).rates, ...(["daily", "refresh", "brief"] as const).map((kind) => rowOf(post({ edition: edition(kind) })).rates)]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(rowOf(post({ edition: edition("asked"), sources: [] })).rates).toBe(false);
    expect(rowOf(post({ edition: edition("intro"), sources: [] })).rates).toBe(false);
  });

  it("holds a thumbs up your Sylo gave the post as lit, and no other post", () => {
    expect(rowOf(post()).lit).toBe(false);
    expect(rowOf(post({ rating: "up" })).lit).toBe(true);
  });

  it("shows one chip per site, opening the first page, so two pages of one site never read as a repeat", () => {
    const row = rowOf(
      post({
        sources: [
          { url: "https://www.nhs.uk/conditions/flu/", title: "Flu", site: "nhs.uk" },
          { url: "https://www.nhs.uk/conditions/cold/", title: "Cold", site: "nhs.uk" },
          { url: "https://www.bbc.co.uk/news/a", title: "News", site: "bbc.co.uk" },
        ],
      }),
    );
    expect(row.sources).toEqual([
      { site: "nhs.uk", url: "https://www.nhs.uk/conditions/flu/" },
      { site: "bbc.co.uk", url: "https://www.bbc.co.uk/news/a" },
    ]);
    expect(row.why?.text).toBe("You asked about trains.");
  });

  it("falls back to the spark for an icon this app lacks, and has no reason for a getting-started post", () => {
    const row = rowOf(post({ topic: { label: "x", icon: "nope" as never }, why: undefined }));
    expect(row.icon).toBe("spark");
    expect(row.why).toBeUndefined();
  });
});

describe("what became of an update", () => {
  it("says the last update was just now, and that nothing new came, in two plain lines", () => {
    expect(updateNotice({ outcome: "done", started: false, why: "too_soon" })).toBe(JUST_UPDATED());
    expect(updateNotice({ outcome: "done", started: false, why: "fresh" })).toBe(JUST_UPDATED());
    expect(JUST_UPDATED()).toBe("Just updated. Give it a moment, then pull again for more.");
    expect(NOTHING_NEW()).toBe("Nothing new right now. Pull again in a little while.");
    expect(NOTHING_NEW()).not.toMatch(/up to date|checked|tomorrow/i);
  });

  it("offers a retry for a pull that did not go through or did not finish, and for no other", () => {
    expect(retryable({ outcome: "offline" })).toBe(true);
    expect(retryable({ outcome: "refused" })).toBe(true);
    expect(retryable({ outcome: "done" })).toBe(false);
    expect(retryable({ outcome: "unsupported" })).toBe(false);
    expect(REFRESH_TIMED_OUT()).not.toMatch(/agent|assistant|bot/i);
  });

  it("says a pull was held back because of too many, and that the Sparks are used", () => {
    expect(updateNotice({ outcome: "done", started: false, why: "capped" })).toBe("That's a lot of refreshes. Try again in a while.");
    expect(updateNotice({ outcome: "done", started: false, why: "spent" })).toBe("Your Sylo has used what it can spend for now. Try again later.");
    expect(updateNotice({ outcome: "done", started: false, why: "capped" })).not.toMatch(/all for today|tomorrow/i);
  });

  it("says the brief changed nothing", () => {
    expect(updateNotice({ outcome: "done", started: false, why: "unchanged" })).toBe("Nothing new worth your time today. More tomorrow morning.");
  });

  it("says nothing of an update that started or is already running", () => {
    expect(updateNotice({ outcome: "done", started: true })).toBeNull();
    expect(updateNotice({ outcome: "done", started: false, why: "running" })).toBeNull();
  });

  it("says when it could not be asked", () => {
    expect(updateNotice({ outcome: "refused" })).toBe("Couldn't update your feed right now.");
    expect(updateNotice({ outcome: "offline" })).toBe("You're offline.");
  });
});

describe("what the toast says of a delete", () => {
  it("counts the posts Undo will put back together", () => {
    expect(deletedWords(1)).toBe("Post deleted");
    expect(deletedWords(3)).toBe("3 posts deleted");
  });
});

const STATS = ["root = Stack([s])", 's = Stats([Stat("Bank rate", "4.25%", "unchanged")])'].join("\n");
const PICTURE = { id: "01J9PICTUREPICTUREPICTURE0", source: 0, w: 1280, h: 720, alt: "A quiet week for trains. Photo from www.example.com", tone: "#aabbcc" };

describe("a post's pictures", () => {
  it("are drawn in the order held, with the wire's words, the site of the page and its colour", () => {
    const row = rowOf(post({ media: [PICTURE, { ...PICTURE, id: "01J9PICTUREPICTUREPICTURE1", tone: undefined }] }));
    expect(row.media.map((m) => m.id)).toEqual(["01J9PICTUREPICTUREPICTURE0", "01J9PICTUREPICTUREPICTURE1"]);
    expect(row.media[0]).toEqual({
      id: PICTURE.id,
      w: 1280,
      h: 720,
      alt: PICTURE.alt,
      tone: "#aabbcc",
      site: "example.com",
      url: "https://www.example.com/a",
    });
    expect(row.media[1]).not.toHaveProperty("tone");
  });

  it("leave out one whose page has no site to show", () => {
    expect(rowOf(post({ media: [{ ...PICTURE, source: 1 }] })).media).toEqual([]);
  });

  it("are none for a post written down for an older connection", () => {
    expect(rowOf(post()).media).toEqual([]);
    expect(rowOf(post())).not.toHaveProperty("card");
  });
});

describe("a post's card", () => {
  it("is held when its block reads as numbers and a comparison, with the site of its page", () => {
    const row = rowOf(post({ card: { title: "Where the rates stand", ui: STATS, source: 0 } }));
    expect(row.card).toEqual({ title: "Where the rates stand", ui: STATS, site: "example.com", url: "https://www.example.com/a" });
  });

  it("is not drawn when its block holds a tap, a link, an unknown part, plain words, nothing, or more than twelve statements", () => {
    const blocks = [
      ["root = Stack([b])", 'b = Buttons([Button("Yes")])'],
      ["root = Stack([s, l])", 's = Stats([Stat("A", "1")])', 'l = Link("https://example.com", "A page")'],
      ["root = Stack([c])", 'c = Checklist("Before", ["a"])'],
      ["root = Stack([w])", 'w = Weather("Lisbon", "24", "Sun")'],
      ["just words, no block"],
      ["root = Stack([])"],
      ["root = Stack([s])", ...Array.from({ length: 12 }, (_, i) => `s${i} = Stats([Stat("A", "${i}")])`), 's = Stats([Stat("A", "1")])'],
    ];
    for (const lines of blocks) expect(cardReadable(lines.join("\n")), lines[0]).toBe(false);
    expect(cardReadable(STATS)).toBe(true);
    expect(rowOf(post({ card: { title: "x", ui: blocks[0].join("\n"), source: 0 } }))).not.toHaveProperty("card");
  });

  it("is not drawn when the page it names has no site", () => {
    expect(rowOf(post({ card: { title: "x", ui: STATS, source: 1 } }))).not.toHaveProperty("card");
  });
});

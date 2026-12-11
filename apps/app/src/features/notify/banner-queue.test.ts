import { describe, expect, it } from "vitest";

import { todoThings } from "../things/todo-model";
import type { TodoList } from "../things/todos";
import { BANNER, bannerFor, dropExpired, EMPTY_BANNERS, forget, isIdle, offer, parseSeen, TASKS_ROUTE, takeNext, taskRoute } from "./banner-queue";

const NOW = 1_800_000_000_000;
const item = (id: string, at = NOW, title = `Title of ${id}`) => ({ id, title, at, target: `/things/${id}` });
const front = { now: NOW, suppressed: null, away: false } as const;

describe("what makes a banner", () => {
  it("is a run that ended done", () => {
    expect(bannerFor({ kind: "run_end", runId: "r1", title: "Plans", outcome: "done", at: NOW })).toEqual({
      id: "r1",
      title: "Plans",
      at: NOW,
      target: "/things/r1",
    });
  });

  it("is never a run that failed or was stopped", () => {
    expect(bannerFor({ kind: "run_end", runId: "r1", title: "Plans", outcome: "failed", at: NOW })).toBeNull();
    expect(bannerFor({ kind: "run_end", runId: "r1", title: "Plans", outcome: "stopped", at: NOW })).toBeNull();
  });

  it("is a to-do done by the chat or a fact, never this device's own hand", () => {
    expect(bannerFor({ kind: "todo_done", id: "t1", title: "Connect email", by: "server", at: NOW })).toMatchObject({ id: "t1", target: "/things/t1" });
    expect(bannerFor({ kind: "todo_done", id: "t1", title: "Connect email", by: "chat", at: NOW })).not.toBeNull();
    expect(bannerFor({ kind: "todo_done", id: "t1", title: "Connect email", by: "hand", at: NOW })).toBeNull();
  });

  it("is never a to-do onboarding itself finished: the name and the look the person just chose", () => {
    for (const starter of ["named", "hatched"]) {
      expect(bannerFor({ kind: "todo_done", id: "t1", starter, title: "Give me a name", by: "server", at: NOW }), starter).toBeNull();
    }
    expect(bannerFor({ kind: "todo_done", id: "t1", starter: "connect", title: "Connect email", by: "server", at: NOW })).not.toBeNull();
  });

  it("opens the task's own page: what used to be a subtask is a task of its own in the flat list", () => {
    const list: TodoList = {
      items: [
        { id: "t-aaaaaaaaaa", starter: "connect", addedAt: 1, state: "todo" },
        { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: 1, state: "done", doneAt: 2, by: "fact" },
      ],
      order: ["t:t-aaaaaaaaaa"],
      offered: ["connect", "connect-email"],
    };
    const pages = todoThings(list, { wallet: true }).map((thing) => taskRoute(thing.id));
    const child = list.items[1];
    const banner = bannerFor({ kind: "todo_done", id: child.id, title: "Connect your email", by: "server", at: NOW });
    expect(banner).toMatchObject({ id: "t-bbbbbbbbbb", target: "/things/t-bbbbbbbbbb" });
    expect(pages).toContain(banner?.target);
  });

  it("is never a sticker: the stickers frame is not a source", () => {
    expect(bannerFor({ kind: "stickers" })).toBeNull();
  });

  it("opens a task's page by its id, safely", () => {
    expect(bannerFor({ kind: "run_end", runId: "a/b c", title: "x", outcome: "done", at: NOW })?.target).toBe("/things/a%2Fb%20c");
  });
});

describe("the queue", () => {
  it("shows one banner per completion, in the order they ended", () => {
    let q = offer(EMPTY_BANNERS, item("b", NOW + 2), front);
    q = offer(q, item("a", NOW + 1), front);
    const first = takeNext(q, 1);
    expect(first?.banner).toMatchObject({ key: 1, label: "Done", title: "Title of a", target: "/things/a", ids: ["a"] });
    expect(first && takeNext(first.queue, 2)?.banner).toMatchObject({ title: "Title of b" });
  });

  it("has nothing to show when nothing waits", () => {
    expect(takeNext(EMPTY_BANNERS, 1)).toBeNull();
    expect(isIdle(EMPTY_BANNERS)).toBe(true);
    expect(isIdle(offer(EMPTY_BANNERS, item("a"), front))).toBe(false);
  });

  it("ignores a null (a source that makes no banner)", () => {
    expect(offer(EMPTY_BANNERS, null, front)).toBe(EMPTY_BANNERS);
  });

  it("gives each id at most one banner: one waiting, shown or dropped is not queued again", () => {
    let q = offer(EMPTY_BANNERS, item("a"), front);
    expect(offer(q, item("a"), front)).toBe(q);
    q = takeNext(q, 1)?.queue ?? q;
    expect(offer(q, item("a"), front)).toBe(q);
    const dropped = offer(EMPTY_BANNERS, item("b"), { ...front, suppressed: "tasks" });
    expect(offer(dropped, item("b"), front)).toBe(dropped);
  });

  it("drops, never queues, a banner for a moment it must not show in; the id has had its moment", () => {
    const q = offer(EMPTY_BANNERS, item("a"), { ...front, suppressed: "tasks" });
    expect(isIdle(q)).toBe(true);
    expect(q.seen).toEqual(["a"]);
  });

  it("collapses three or more waiting into one that opens Tasks", () => {
    let q = EMPTY_BANNERS;
    for (const id of ["a", "b", "c"]) q = offer(q, item(id), front);
    const next = takeNext(q, 1);
    expect(next?.banner).toMatchObject({ title: "3 tasks done", target: TASKS_ROUTE, ids: ["a", "b", "c"] });
    expect(next && isIdle(next.queue)).toBe(true);
    expect(next?.queue.seen).toEqual(["a", "b", "c"]);
  });

  it("keeps two as two", () => {
    let q = offer(EMPTY_BANNERS, item("a"), front);
    q = offer(q, item("b"), front);
    expect(takeNext(q, 1)?.banner).toMatchObject({ title: "Title of a" });
  });

  it("drops what waited more than 20 s: the list shows it", () => {
    const q = offer(EMPTY_BANNERS, item("a"), front);
    expect(dropExpired(q, NOW + BANNER.dropAfterMs)).toBe(q);
    const late = dropExpired(q, NOW + BANNER.dropAfterMs + 1);
    expect(isIdle(late)).toBe(true);
    expect(late.seen).toEqual(["a"]);
    expect(takeNext(late, 1)).toBeNull();
  });

  it("keeps the last 200 ids, oldest dropped", () => {
    let q = EMPTY_BANNERS;
    for (let i = 0; i < 205; i++) q = offer(q, item(`r${i}`), { ...front, suppressed: "tasks" });
    expect(q.seen).toHaveLength(BANNER.seenMax);
    expect(q.seen[0]).toBe("r5");
    expect(q.seen.at(-1)).toBe("r204");
  });

  it("marks ids seen where a banner was dropped at show time", () => {
    expect(forget(EMPTY_BANNERS, ["a", "b"]).seen).toEqual(["a", "b"]);
  });
});

describe("coming back", () => {
  const away = { ...front, away: true } as const;

  it("is one banner at most for what ended while away", () => {
    let q = EMPTY_BANNERS;
    for (const id of ["a", "b"]) q = offer(q, item(id), away);
    expect(q.waiting).toEqual([]);
    const next = takeNext(q, 1);
    expect(next?.banner).toMatchObject({ title: "2 tasks done while you were away", target: TASKS_ROUTE, ids: ["a", "b"] });
    expect(next && isIdle(next.queue)).toBe(true);
  });

  it("tells one alone as it is, and many however many", () => {
    expect(takeNext(offer(EMPTY_BANNERS, item("a"), away), 1)?.banner).toMatchObject({ title: "Title of a", target: "/things/a" });
    let q = EMPTY_BANNERS;
    for (const id of ["a", "b", "c", "d"]) q = offer(q, item(id), away);
    expect(takeNext(q, 1)?.banner.title).toBe("4 tasks done while you were away");
  });

  it("tells each id once, away or not", () => {
    let q = offer(EMPTY_BANNERS, item("a"), away);
    q = takeNext(q, 1)?.queue ?? q;
    expect(offer(q, item("a"), front)).toBe(q);
  });

  it("comes first, ahead of what completed since", () => {
    let q = offer(EMPTY_BANNERS, item("a"), away);
    q = offer(q, item("b"), front);
    const first = takeNext(q, 1);
    expect(first?.banner).toMatchObject({ ids: ["a"] });
    expect(first && takeNext(first.queue, 2)?.banner).toMatchObject({ ids: ["b"] });
  });
});

describe("the ids kept on the device", () => {
  it("round-trip, capped, and nothing else is read", () => {
    expect(parseSeen(JSON.stringify(["a", "b"]))).toEqual(["a", "b"]);
    expect(parseSeen(null)).toEqual([]);
    expect(parseSeen("nope")).toEqual([]);
    expect(parseSeen(JSON.stringify({ a: 1 }))).toEqual([]);
    expect(parseSeen(JSON.stringify(["a", 3, "", null, "b"]))).toEqual(["a", "b"]);
    expect(parseSeen(JSON.stringify(Array.from({ length: 300 }, (_, i) => `r${i}`)))).toHaveLength(BANNER.seenMax);
  });
});

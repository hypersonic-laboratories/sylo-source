import { ATTACH_PART_BYTES } from "@sylo/protocol/client/attachments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachEvent, AttachPart } from "@/core/chat/store";

import { BUSY_TRIES, BUSY_WAIT_MAX_MS, BUSY_WAIT_MS, canSend, type Picked, type Prepared, Staging, UPLOADS_AT_ONCE, type Uploading } from "./staging";

type Result = Extract<AttachEvent, { kind: "attach_result" }>;

const photo = (name: string, size = 500_000): Picked => ({ name, mime: "image/jpeg", size, kind: "image", source: name, w: 4000, h: 3000 });
const file = (name: string, size = 20_000): Picked => ({ name, mime: "application/pdf", size, kind: "file", source: name });

function setup(options: { takes?: boolean; bytesOf?: (chip: string) => number; unreadable?: string } = {}) {
  let takes = options.takes ?? true;
  let n = 0;
  const parts: AttachPart[] = [];
  /** Each message's attachments once every chip it took has ended: the ids that are up, in chip order, and how many failed. */
  const sends: { ids: readonly string[]; failed: number }[] = [];
  const handed: string[][] = [];
  const answered = new Set<string>();
  let preparing = 0;
  let mostPreparing = 0;
  const staging = new Staging({
    newId: () => `id${++n}`,
    takes: () => takes,
    put: (part) => parts.push(part),
    prepare: async (chip): Promise<Prepared> => {
      preparing += 1;
      mostPreparing = Math.max(mostPreparing, preparing);
      // a few turns of the queue, as reading a picture and shrinking it takes
      for (let i = 0; i < 3; i++) await Promise.resolve();
      preparing -= 1;
      if (chip.name === options.unreadable) throw new Error("no");
      return { bytes: new Uint8Array(options.bytesOf?.(chip.name) ?? 100).fill(1), name: chip.name, mime: chip.mime };
    },
    sent: (chips) => handed.push(chips.map((chip) => chip.name)),
  });
  const flush = () => vi.advanceTimersByTimeAsync(0);
  /** The person presses Send: the chips that did not fail leave the composer with the message, and what they come to is noted once they have all ended. */
  const send = (): Uploading | undefined => {
    const bundle = staging.detach();
    void bundle?.settled.then(({ refs, failed }) => sends.push({ ids: refs.map((ref) => ref.id), failed }));
    return bundle;
  };
  /** The part sent that is not answered yet: the oldest, or the oldest of the named chip's. */
  const waiting = (name?: string) => parts.find((p) => !answered.has(p.opId) && (name === undefined || p.name === name));
  /** Answers the oldest part not answered yet (the last one sent, when one chip goes at a time): taken, or (its last) kept. */
  const answer = async (kept: Partial<Result> = {}, name?: string) => {
    const part = waiting(name);
    if (part === undefined) throw new Error("nothing to answer");
    answered.add(part.opId);
    const done = part.part === part.parts;
    const base = { kind: "attach_result" as const, opId: part.opId, attach: part.attach };
    staging.hear(
      done
        ? { ...base, outcome: "done", what: "file", mime: part.mime, size: part.total, ...kept }
        : { ...base, outcome: "part", received: part.part, ...kept },
    );
    await flush();
  };
  /** Answers every part of every chip until none waits: each is kept. */
  const answerAll = async (order: "oldest" | "newest" = "oldest") => {
    for (let i = 0; i < 200; i++) {
      const open = parts.filter((p) => !answered.has(p.opId));
      const part = order === "oldest" ? open[0] : open.at(-1);
      if (part === undefined) return;
      await answer({}, part.name);
    }
  };
  const refuse = async (code: Result["code"], name?: string) => {
    const last = name === undefined ? parts.at(-1) : [...parts].reverse().find((p) => p.name === name);
    if (last === undefined) throw new Error("nothing sent");
    answered.add(last.opId);
    staging.hear({ kind: "attach_result", opId: last.opId, attach: last.attach, outcome: "refused", code });
    await flush();
  };
  /** The chips with a part on its way (sent, not answered), by name: what is going up at this moment. */
  const inFlight = () => [...new Set(parts.filter((p) => !answered.has(p.opId)).map((p) => p.name))];
  return {
    staging,
    parts,
    send,
    sends,
    handed,
    flush,
    answer,
    answerAll,
    refuse,
    inFlight,
    mostPreparing: () => mostPreparing,
    setTakes: (value: boolean) => {
      takes = value;
    },
    view: () => staging.getSnapshot(),
    phases: () => staging.getSnapshot().chips.map((chip) => `${chip.name}:${chip.phase}${chip.phase === "uploading" ? `:${chip.percent}` : ""}`),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("staging chips", () => {
  it("shows every chip at once, all going up together when there are places for them", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg"), file("c.pdf")]);
    await t.flush();
    expect(t.phases()).toEqual(["a.jpg:uploading:0", "b.jpg:uploading:0", "c.pdf:uploading:0"]);
  });

  it("keeps each chip's parts in order and takes it as kept when its own last part is answered", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 2 });
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await t.flush();
    expect(t.parts.map((p) => `${p.name}:${p.part}`)).toEqual(["a.jpg:1", "b.jpg:1"]);
    await t.answer({}, "b.jpg");
    expect(t.parts.map((p) => `${p.name}:${p.part}`)).toEqual(["a.jpg:1", "b.jpg:1", "b.jpg:2"]);
    await t.answer({}, "b.jpg");
    expect(t.phases()).toEqual(["a.jpg:uploading:0", "b.jpg:ready"]);
    await t.answer({}, "a.jpg");
    await t.answer({}, "a.jpg");
    expect(t.phases()).toEqual(["a.jpg:ready", "b.jpg:ready"]);
    expect(t.view().chips.map((chip) => chip.ref?.id)).toEqual([t.parts[0]?.attach, t.parts[1]?.attach]);
  });

  it("shows a percent that only goes up while a chip's parts go", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 4 });
    t.staging.add([file("big.pdf")]);
    await t.flush();
    const seen: number[] = [];
    t.staging.subscribe(() => seen.push(t.view().chips[0]?.percent ?? -1));
    await t.answer();
    await t.answer();
    await t.answer();
    expect(t.phases()).toEqual(["big.pdf:uploading:75"]);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it("stages at most eight and says how many were left out", () => {
    const t = setup({ takes: false });
    const added = t.staging.add(Array.from({ length: 10 }, (_, i) => photo(`p${i}.jpg`)));
    expect(added).toEqual({ added: 8, dropped: 2 });
    expect(t.view().room).toBe(0);
    expect(t.staging.add([photo("x.jpg")])).toEqual({ added: 0, dropped: 1 });
  });

  it("offers only the room left", () => {
    const t = setup({ takes: false });
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    expect(t.view().room).toBe(6);
  });

  it("stages a file over 100 MB as a failure that says why, and sends nothing of it", async () => {
    const t = setup();
    t.staging.add([file("huge.pdf", 101 * 1024 * 1024)]);
    await t.flush();
    expect(t.view().chips[0]).toMatchObject({ phase: "failed", failure: "too_big_here" });
    expect(t.parts).toEqual([]);
  });

  it("keeps queued chips waiting while your Sylo takes none, and sends them once it does", async () => {
    const t = setup({ takes: false });
    t.staging.add([photo("a.jpg")]);
    await t.flush();
    expect(t.phases()).toEqual(["a.jpg:queued"]);
    t.setTakes(true);
    t.staging.poke();
    await t.flush();
    expect(t.phases()).toEqual(["a.jpg:uploading:0"]);
  });

  it("fails a chip whose bytes can't be read and goes on to the next", async () => {
    const t = setup({ unreadable: "bad.jpg" });
    t.staging.add([photo("bad.jpg"), photo("ok.jpg")]);
    await t.flush();
    expect(t.phases()).toEqual(["bad.jpg:failed", "ok.jpg:uploading:0"]);
    expect(t.view().chips[0]?.failure).toBe("unreadable_here");
  });

  it("fails with your Sylo's reason, and Retry starts again from the first part as a new attachment", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 2 });
    t.staging.add([file("a.pdf")]);
    await t.flush();
    await t.answer();
    expect(t.parts.map((p) => p.part)).toEqual([1, 2]);
    await t.refuse("unavailable");
    expect(t.view().chips[0]).toMatchObject({ phase: "failed", failure: "unavailable" });
    const first = t.parts[0]?.attach;
    t.staging.retry(t.view().chips[0]?.id ?? "");
    await t.flush();
    expect(t.phases()).toEqual(["a.pdf:uploading:0"]);
    expect(t.parts.at(-1)).toMatchObject({ part: 1 });
    expect(t.parts.at(-1)?.attach).not.toBe(first);
    expect(t.view().chips[0]?.failure).toBeUndefined();
  });

  it("fails a chip that gets no answer, and the others go on", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await t.flush();
    await t.answer({}, "b.jpg");
    await vi.advanceTimersByTimeAsync(31_000);
    expect(t.phases()).toEqual(["a.jpg:failed", "b.jpg:ready"]);
    expect(t.view().chips[0]?.failure).toBe("stalled");
  });

  it("takes a queued chip away without ever sending it", async () => {
    const t = setup();
    t.staging.add(Array.from({ length: UPLOADS_AT_ONCE + 1 }, (_, i) => photo(`p${i}.jpg`)));
    await t.flush();
    expect(t.phases().at(-1)).toBe(`p${UPLOADS_AT_ONCE}.jpg:queued`);
    t.staging.remove(t.view().chips[UPLOADS_AT_ONCE]?.id ?? "");
    await t.answerAll();
    expect(t.phases()).toEqual(Array.from({ length: UPLOADS_AT_ONCE }, (_, i) => `p${i}.jpg:ready`));
    expect(new Set(t.parts.map((p) => p.attach)).size).toBe(UPLOADS_AT_ONCE);
  });

  it("lets the part in flight finish when the chip is taken away, and its place goes to the next chip", async () => {
    const t = setup({ bytesOf: (name) => (name === "a.pdf" ? ATTACH_PART_BYTES * 3 : 10) });
    t.staging.add([file("a.pdf"), file("b.pdf"), file("c.pdf"), file("d.pdf"), file("e.pdf")]);
    await t.flush();
    expect(t.phases()).toEqual(["a.pdf:uploading:0", "b.pdf:uploading:0", "c.pdf:uploading:0", "d.pdf:uploading:0", "e.pdf:queued"]);
    t.staging.remove(t.view().chips[0]?.id ?? "");
    // its place is held until the part in flight is let go of
    expect(t.phases()).toEqual(["b.pdf:uploading:0", "c.pdf:uploading:0", "d.pdf:uploading:0", "e.pdf:queued"]);
    await t.answer({}, "a.pdf");
    expect(t.parts.filter((p) => p.name === "a.pdf" && p.part === 2)).toEqual([]);
    expect(t.phases()).toEqual(["b.pdf:uploading:0", "c.pdf:uploading:0", "d.pdf:uploading:0", "e.pdf:uploading:0"]);
  });

  it("drops a chip taken away while its bytes are still being prepared", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    t.staging.remove(t.view().chips[0]?.id ?? "");
    await t.flush();
    expect(t.parts.every((p) => p.name === "b.jpg")).toBe(true);
    expect(t.phases()).toEqual(["b.jpg:uploading:0"]);
  });
});

describe("sending with chips", () => {
  it("takes every chip that is up off the composer at the tap, with their references at once", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), file("b.pdf")]);
    await t.flush();
    await t.answer();
    await t.answer();
    const ids = t.view().chips.map((chip) => chip.ref?.id);
    const bundle = t.send();
    expect(bundle?.refs().map((ref) => ref.id)).toEqual(ids);
    expect(t.handed).toEqual([["a.jpg", "b.pdf"]]);
    expect(t.view().chips).toEqual([]);
    await t.flush();
    expect(t.sends).toEqual([{ ids, failed: 0 }]);
  });

  it("never waits on an upload: the chips still going leave the composer at the tap, which is free for the next message at once", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await t.flush();
    await t.answer();
    t.send();
    expect(t.view().chips).toEqual([]);
    expect(t.view().leaving).toBe(1);
    // the next message's words and chips are taken while the first one's picture is still going up
    expect(canSend(t.view(), true)).toBe(true);
    expect(t.staging.add([photo("c.jpg")])).toEqual({ added: 1, dropped: 0 });
    expect(canSend(t.view(), false)).toBe(true);
    expect(t.sends).toEqual([]);
    await t.answer({}, "b.jpg");
    expect(t.sends).toHaveLength(1);
    expect(t.sends[0]?.ids).toHaveLength(2);
    expect(t.view().leaving).toBe(0);
    expect(t.view().chips.map((chip) => chip.name)).toEqual(["c.jpg"]);
  });

  it("gives each message its own chips: a second one's are never the first one's", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg")]);
    await t.flush();
    const first = t.send();
    t.staging.add([photo("b.jpg")]);
    await t.flush();
    const second = t.send();
    expect(first?.chips.map((chip) => chip.name)).toEqual(["a.jpg"]);
    expect(second?.chips.map((chip) => chip.name)).toEqual(["b.jpg"]);
    await t.answerAll();
    expect(t.sends.map((sent) => sent.ids)).toEqual([[first?.chips[0]?.attach], [second?.chips[0]?.attach]]);
  });

  it("offers Send beside a failed chip when another is ready, takes only the ready one, and leaves the failed chip on the composer", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await t.flush();
    await t.answer();
    await t.refuse("quota");
    expect(t.phases()).toEqual(["a.jpg:ready", "b.jpg:failed"]);
    expect(canSend(t.view(), false)).toBe(true);
    expect(canSend(t.view(), true)).toBe(true);
    const ready = t.view().chips[0]?.ref?.id;
    expect(
      t
        .send()
        ?.refs()
        .map((ref) => ref.id),
    ).toEqual([ready]);
    expect(t.handed).toEqual([["a.jpg"]]);
    expect(t.phases()).toEqual(["b.jpg:failed"]);
    expect(t.view().chips[0]?.failure).toBe("quota");
  });

  it("offers Send for words beside only failed chips, and takes nothing with them", async () => {
    const t = setup();
    t.staging.add([file("huge.pdf", 101 * 1024 * 1024), file("thing.xyz")]);
    await t.flush();
    await t.refuse("not_allowed_type");
    expect(t.phases()).toEqual(["huge.pdf:failed", "thing.xyz:failed"]);
    expect(canSend(t.view(), false)).toBe(false);
    expect(canSend(t.view(), true)).toBe(true);
    expect(t.send()).toBeUndefined();
    expect(t.phases()).toEqual(["huge.pdf:failed", "thing.xyz:failed"]);
  });

  it("settles a message's chip that fails after the tap as failed, and Retry puts it up again for the same message", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await t.flush();
    const bundle = t.send();
    await t.answer({}, "a.jpg");
    await t.refuse("unavailable", "b.jpg");
    expect(t.sends).toEqual([{ ids: [bundle?.chips[0]?.attach], failed: 1 }]);
    const again = bundle?.retryFailed();
    expect(again?.chips.map((chip) => chip.name)).toEqual(["b.jpg"]);
    // a new try is a new attachment
    expect(again?.chips[0]?.attach).not.toBe(bundle?.chips[1]?.attach);
    void again?.settled.then(({ refs, failed }) => t.sends.push({ ids: refs.map((ref) => ref.id), failed }));
    await t.flush();
    await t.answer({}, "b.jpg");
    expect(t.sends.at(-1)).toEqual({ ids: [again?.chips[0]?.attach], failed: 0 });
    expect(t.view().chips).toEqual([]);
  });

  it("lets go of a message's failed chips when the message is deleted, and of one still going up, whose upload stops", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 3 });
    t.staging.add([photo("a.jpg")]);
    await t.flush();
    const failed = t.send();
    await t.refuse("unavailable", "a.jpg");
    expect(t.sends).toEqual([{ ids: [], failed: 1 }]);
    failed?.release();
    // nothing of it is left to put up again
    expect(failed?.retryFailed()).toBeUndefined();
    t.staging.add([photo("b.jpg")]);
    await t.flush();
    const going = t.send();
    expect(t.view().leaving).toBe(1);
    const bParts = () => t.parts.filter((p) => p.name === "b.jpg").length;
    const sentBefore = bParts();
    going?.release();
    expect(t.view().leaving).toBe(0);
    await t.answer({}, "b.jpg");
    await vi.advanceTimersByTimeAsync(60_000);
    // the part in flight was answered, and no further part of it went
    expect(bParts()).toBe(sentBefore);
    expect(t.sends.at(-1)).toEqual({ ids: [], failed: 1 });
  });

  it("offers Send for words alone or a chip, never for nothing", () => {
    const t = setup({ takes: false });
    expect(canSend(t.view(), false)).toBe(false);
    expect(canSend(t.view(), true)).toBe(true);
    t.staging.add([photo("a.jpg")]);
    expect(canSend(t.view(), false)).toBe(true);
  });

  it("fails a chip as offline when the session says it is, and the chip stays for Retry", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg")]);
    await t.flush();
    const last = t.parts.at(-1);
    t.staging.hear({ kind: "attach_result", opId: last?.opId ?? "", attach: last?.attach ?? "", outcome: "offline" });
    await t.flush();
    expect(t.view().chips[0]).toMatchObject({ phase: "failed", failure: "offline" });
  });

  it("lets go of everything on reset, and a message whose chips were still going settles as failed, never as nothing", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg")]);
    await t.flush();
    t.send();
    t.staging.add([photo("b.jpg")]);
    t.staging.reset();
    await t.flush();
    expect(t.view().chips).toEqual([]);
    expect(t.sends).toEqual([{ ids: [], failed: 1 }]);
  });
});

describe("uploading side by side", () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => `p${i}.jpg`);

  it("takes in the places for the first chips and holds the rest Queued, then gives a place to the next as one ends", async () => {
    const t = setup();
    t.staging.add(names(6).map((name) => photo(name)));
    await t.flush();
    expect(t.phases()).toEqual([
      ...names(UPLOADS_AT_ONCE).map((name) => `${name}:uploading:0`),
      ...names(6)
        .slice(UPLOADS_AT_ONCE)
        .map((name) => `${name}:queued`),
    ]);
    expect(t.inFlight()).toEqual(names(UPLOADS_AT_ONCE));
    await t.answer({}, "p1.jpg");
    expect(t.inFlight()).toEqual([...names(UPLOADS_AT_ONCE).filter((name) => name !== "p1.jpg"), `p${UPLOADS_AT_ONCE}.jpg`]);
    await t.answerAll();
    expect(t.phases()).toEqual(names(6).map((name) => `${name}:ready`));
  });

  it("has the parts of different chips on their way at the same moment, each chip's own parts still one after the other", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 3 });
    t.staging.add([file("a.pdf"), file("b.pdf"), file("c.pdf")]);
    await t.flush();
    // three first parts sent, none answered: three requests overlap
    expect(t.inFlight()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    await t.answer({}, "b.pdf");
    // b's second part goes only now that its first was taken; a and c are still waiting on their first
    expect(t.parts.filter((p) => p.name === "b.pdf").map((p) => p.part)).toEqual([1, 2]);
    expect(t.parts.filter((p) => p.name === "a.pdf").map((p) => p.part)).toEqual([1]);
    expect(t.inFlight()).toEqual(["a.pdf", "c.pdf", "b.pdf"]);
  });

  it("goes by one chip's own answers: another chip's answer moves only that chip", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 4 });
    t.staging.add([file("a.pdf"), file("b.pdf")]);
    await t.flush();
    await t.answer({}, "a.pdf");
    await t.answer({}, "a.pdf");
    await t.answer({}, "b.pdf");
    expect(t.phases()).toEqual(["a.pdf:uploading:50", "b.pdf:uploading:25"]);
  });

  it("sends the ids in the order of the chips, never the order the uploads landed in", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), file("b.pdf"), photo("c.jpg"), file("d.pdf")]);
    await t.flush();
    const attach = (name: string) => t.parts.find((p) => p.name === name)?.attach;
    t.send();
    for (const name of ["d.pdf", "b.pdf", "c.jpg", "a.jpg"]) await t.answer({}, name);
    expect(t.sends).toEqual([{ ids: ["a.jpg", "b.pdf", "c.jpg", "d.pdf"].map(attach), failed: 0 }]);
  });

  it("settles a message's chips once the last of them is kept, whichever it is", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    await t.flush();
    t.send();
    await t.answer({}, "c.jpg");
    await t.answer({}, "a.jpg");
    expect(t.sends).toEqual([]);
    await t.answer({}, "b.jpg");
    expect(t.sends).toHaveLength(1);
    expect(t.sends[0]?.ids).toHaveLength(3);
  });

  it("lets one chip fail without holding up or dropping the others: the rest are kept, the failed one stays on the composer for Retry", async () => {
    const t = setup({ bytesOf: () => ATTACH_PART_BYTES * 2 });
    t.staging.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    await t.flush();
    await t.answer({}, "a.jpg");
    await t.refuse("unreadable", "b.jpg");
    expect(t.phases()).toEqual(["a.jpg:uploading:50", "b.jpg:failed", "c.jpg:uploading:0"]);
    await t.answer({}, "a.jpg");
    await t.answer({}, "c.jpg");
    await t.answer({}, "c.jpg");
    expect(
      t
        .send()
        ?.refs()
        .map((ref) => ref.id),
    ).toEqual([t.parts[0]?.attach, t.parts.find((p) => p.name === "c.jpg")?.attach]);
    expect(t.phases()).toEqual(["b.jpg:failed"]);
    expect(t.view().chips[0]?.failure).toBe("unreadable");
  });

  it("lets one chip stall without holding up the others", async () => {
    const t = setup();
    t.staging.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    await t.flush();
    await t.answer({}, "a.jpg");
    await vi.advanceTimersByTimeAsync(20_000);
    await t.answer({}, "c.jpg");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(t.phases()).toEqual(["a.jpg:ready", "b.jpg:failed", "c.jpg:ready"]);
    expect(t.view().chips[1]?.failure).toBe("stalled");
  });

  it("starts the next chip as one ends in failure, and Retry of the failed one takes a place like any other", async () => {
    const t = setup();
    t.staging.add(names(5).map((name) => photo(name)));
    await t.flush();
    await t.refuse("unavailable", "p0.jpg");
    expect(t.inFlight()).toEqual(["p1.jpg", "p2.jpg", "p3.jpg", "p4.jpg"]);
    t.staging.retry(t.view().chips[0]?.id ?? "");
    await t.flush();
    // four are going, so the retried one waits for a place
    expect(t.phases()[0]).toBe("p0.jpg:queued");
    await t.answer({}, "p2.jpg");
    expect(t.phases()[0]).toBe("p0.jpg:uploading:0");
    await t.answerAll();
    expect(t.phases()).toEqual(names(5).map((name) => `${name}:ready`));
  });

  it("prepares one chip at a time, while the ones prepared go up", async () => {
    const t = setup();
    t.staging.add(names(6).map((name) => photo(name)));
    await t.flush();
    expect(t.mostPreparing()).toBe(1);
    expect(t.inFlight()).toHaveLength(UPLOADS_AT_ONCE);
  });

  it("goes on with the others when a chip's bytes can't be read", async () => {
    const t = setup({ unreadable: "bad.jpg" });
    t.staging.add([photo("a.jpg"), photo("bad.jpg"), photo("c.jpg")]);
    await t.flush();
    expect(t.phases()).toEqual(["a.jpg:uploading:0", "bad.jpg:failed", "c.jpg:uploading:0"]);
  });

  it("keeps the chips of a message that goes with no connection Queued until it can take them, then sends them together", async () => {
    const t = setup({ takes: false });
    t.staging.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    await t.flush();
    expect(t.phases()).toEqual(["a.jpg:queued", "b.jpg:queued", "c.jpg:queued"]);
    t.setTakes(true);
    t.staging.poke();
    await t.flush();
    expect(t.inFlight()).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
  });

  describe("when your Sylo takes in fewer at once", () => {
    it("is not a failure: the chips told busy wait Queued, the places match what it takes, and every chip is kept in the end", async () => {
      const t = setup();
      t.staging.add(names(4).map((name) => photo(name)));
      await t.flush();
      // it took two and said busy to the other two
      await t.refuse("busy", "p3.jpg");
      await t.refuse("busy", "p2.jpg");
      await t.flush();
      expect(t.phases()).toEqual(["p0.jpg:uploading:0", "p1.jpg:uploading:0", "p2.jpg:queued", "p3.jpg:queued"]);
      expect(t.inFlight()).toEqual(["p0.jpg", "p1.jpg"]);
      // the places are two now, so a third is not tried while two go
      await t.answer({}, "p0.jpg");
      expect(t.inFlight()).toEqual(["p1.jpg", "p2.jpg"]);
      await t.answer({}, "p1.jpg");
      expect(t.inFlight()).toEqual(["p2.jpg", "p3.jpg"]);
      await t.answerAll();
      expect(t.phases()).toEqual(names(4).map((name) => `${name}:ready`));
      expect(t.view().chips.every((chip) => chip.failure === undefined)).toBe(true);
    });

    it("asks again as a new try of the chip, never reusing the refused id", async () => {
      const t = setup();
      t.staging.add([photo("a.jpg"), photo("b.jpg")]);
      await t.flush();
      const first = t.parts.find((p) => p.name === "b.jpg")?.attach;
      await t.refuse("busy", "b.jpg");
      await t.answer({}, "a.jpg");
      const again = t.parts.filter((p) => p.name === "b.jpg");
      expect(again).toHaveLength(2);
      expect(again[1]?.attach).not.toBe(first);
      await t.answer({}, "b.jpg");
      expect(t.phases()).toEqual(["a.jpg:ready", "b.jpg:ready"]);
      expect(t.view().chips[1]?.ref?.id).toBe(again[1]?.attach);
    });

    it("waits and asks again when it is busy and none of ours is going (another device is sending), and fails as busy after trying a number of times", async () => {
      const t = setup();
      t.staging.add([photo("a.jpg")]);
      await t.flush();
      await t.refuse("busy");
      expect(t.phases()).toEqual(["a.jpg:queued"]);
      expect(t.parts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(BUSY_WAIT_MS - 1);
      expect(t.parts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2);
      await t.flush();
      expect(t.parts).toHaveLength(2);
      expect(t.phases()).toEqual(["a.jpg:uploading:0"]);
      for (let i = 1; i < BUSY_TRIES; i++) {
        await t.refuse("busy");
        await vi.advanceTimersByTimeAsync(BUSY_WAIT_MAX_MS);
        await t.flush();
      }
      await t.refuse("busy");
      expect(t.view().chips[0]).toMatchObject({ phase: "failed", failure: "busy" });
    });

    it("keeps a chip waiting for a place when the person takes it away, and sends nothing of it", async () => {
      const t = setup();
      t.staging.add([photo("a.jpg")]);
      await t.flush();
      await t.refuse("busy");
      t.staging.remove(t.view().chips[0]?.id ?? "");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(t.parts).toHaveLength(1);
      expect(t.view().chips).toEqual([]);
    });

    it("settles the message only when the chips told busy have been kept as well", async () => {
      const t = setup();
      t.staging.add([photo("a.jpg"), photo("b.jpg")]);
      await t.flush();
      t.send();
      await t.refuse("busy", "b.jpg");
      await t.answer({}, "a.jpg");
      expect(t.sends).toEqual([]);
      await t.answer({}, "b.jpg");
      expect(t.sends).toHaveLength(1);
      expect(t.sends[0]?.ids).toHaveLength(2);
    });
  });
});

describe("a limit below the chat's (Remote over a connection without attach_eight takes four)", () => {
  it("offers only the room left under it and says how many were left out", () => {
    const t = setup({ takes: false });
    t.staging.setMax(4);
    expect(t.view()).toMatchObject({ max: 4, room: 4 });
    expect(t.staging.add(Array.from({ length: 6 }, (_, i) => photo(`p${i}.jpg`)))).toEqual({ added: 4, dropped: 2 });
    expect(t.view().room).toBe(0);
  });

  it("goes back to the chat's eight, and never above them", () => {
    const t = setup({ takes: false });
    t.staging.setMax(4);
    t.staging.setMax(99);
    expect(t.view().max).toBe(8);
    t.staging.setMax(0);
    expect(t.view().max).toBe(1);
  });
});

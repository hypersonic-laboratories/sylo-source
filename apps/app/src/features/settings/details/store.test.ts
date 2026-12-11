// The person's details, in the store: one ask for the list, changes answered with the list after, the pushed list replacing the held one, each refusal a
// state or a failure, gone with the chat.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import type { BookFor, Detail } from "./model";

type Sent = { type: "get" | "change"; opId: string; change?: unknown };
const chat = vi.hoisted(() => {
  const listeners = new Set<(event: JournalEvent) => void>();
  return {
    live: true,
    sent: [] as { type: "get" | "change"; opId: string; change?: unknown }[],
    answer: undefined as ((sent: { type: "get" | "change"; opId: string; change?: unknown }) => JournalEvent | undefined) | undefined,
    listeners,
  };
});

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/platform/random", () => {
  let n = 0;
  return { newId: () => `op-${++n}` };
});
function emit(event: JournalEvent) {
  for (const listener of [...chat.listeners]) listener(event);
}
function deliver(sent: Sent) {
  chat.sent.push(sent);
  const event = chat.answer?.(sent);
  if (event) emit(event);
  return true;
}
vi.mock("../../chat/live-chat", () => ({
  liveChat: () =>
    chat.live
      ? {
          chat: {
            readDetails: (opId: string) => deliver({ type: "get", opId }),
            changeDetail: (opId: string, change: unknown) => deliver({ type: "change", opId, change }),
            changePerson: (opId: string, change: unknown) => deliver({ type: "change", opId, change }),
            onJournal: (listener: (event: JournalEvent) => void) => {
              chat.listeners.add(listener);
              return () => chat.listeners.delete(listener);
            },
          },
        }
      : null,
}));

import { linkDetails, useDetails } from "./store";

const AT = Date.UTC(2026, 9, 20, 9, 41);
const detail = (n: number, over: Partial<Detail> = {}): Detail => ({
  id: `d-${"a".repeat(9)}${"abcdefg"[n] ?? "z"}`,
  type: "email",
  value: `me${n}@example.com`,
  at: AT,
  ...over,
});
const listed = (opId: string, details: Detail[], id?: string): JournalEvent => ({ kind: "details", opId, details, ...(id ? { id } : {}) });
const refused = (opId: string, code: "no_keys" | "busy" | "unavailable" | "unknown" | "invalid" | "card" | "full" | "refused"): JournalEvent => ({
  kind: "details",
  opId,
  details: [],
  code,
});
const put = { op: "put", detail: { type: "email", value: "me1@example.com" } } as const;

beforeEach(() => {
  vi.useRealTimers();
  chat.live = true;
  chat.sent = [];
  chat.answer = undefined;
  chat.listeners.clear();
  useDetails.getState().reset();
});

describe("the details, in the store", () => {
  it("asks once for the list and keeps it", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true }), detail(1)]);
    await useDetails.getState().load();
    expect(chat.sent).toMatchObject([{ type: "get" }]);
    expect(useDetails.getState()).toMatchObject({ status: "ready", problem: undefined });
    expect(useDetails.getState().details.map((d) => d.value)).toEqual(["me0@example.com", "me1@example.com"]);
    // nothing is left listening
    expect(chat.listeners.size).toBe(0);
  });

  it("makes each refusal a state, and keeps no list", async () => {
    for (const [code, why] of [
      ["no_keys", "sealed"],
      ["busy", "busy"],
      ["unavailable", "unavailable"],
    ] as const) {
      useDetails.getState().reset();
      chat.answer = ({ opId }) => refused(opId, code);
      await useDetails.getState().load();
      expect(useDetails.getState()).toMatchObject({ status: "problem", problem: why, details: [] });
    }
    useDetails.getState().reset();
    chat.answer = ({ opId }) => ({ kind: "journal_result", opId, outcome: "unsupported" });
    await useDetails.getState().load();
    expect(useDetails.getState()).toMatchObject({ status: "problem", problem: "unsupported" });
  });

  it("says offline when there is no chat, after trying while the connection opens", async () => {
    vi.useFakeTimers();
    chat.live = false;
    const loading = useDetails.getState().load();
    await vi.runAllTimersAsync();
    await loading;
    vi.useRealTimers();
    expect(useDetails.getState()).toMatchObject({ status: "problem", problem: "offline" });
  });

  it("keeps a list it holds through a refresh that fails", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    chat.answer = ({ opId }) => refused(opId, "busy");
    await useDetails.getState().load();
    expect(useDetails.getState()).toMatchObject({ status: "ready", problem: "busy" });
    expect(useDetails.getState().details).toHaveLength(1);
  });

  it("sends a change and holds the list after it, with the id of the detail it was about", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    const after = [detail(0, { primary: true }), detail(1)];
    chat.answer = ({ opId }) => listed(opId, after, after[1]?.id);
    const result = await useDetails.getState().change(put);
    expect(chat.sent.at(-1)).toMatchObject({ type: "change", change: put });
    expect(result).toEqual({ ok: true, id: after[1]?.id });
    expect(useDetails.getState().details).toEqual(after);
    expect(useDetails.getState().busy).toBe(false);
  });

  it("answers a refused change with its code and leaves the list as it was", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    for (const code of ["invalid", "card", "full", "busy", "no_keys"] as const) {
      chat.answer = ({ opId }) => refused(opId, code);
      expect(await useDetails.getState().change(put)).toEqual({ ok: false, failure: code });
      expect(useDetails.getState().details).toHaveLength(1);
    }
  });

  it("reads the list again after a change that got no answer, which may have gone through", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    chat.answer = (sent) =>
      sent.type === "change" ? { kind: "journal_result", opId: sent.opId, outcome: "offline" } : listed(sent.opId, [detail(0, { primary: true }), detail(1)]);
    expect(await useDetails.getState().change(put)).toEqual({ ok: false, failure: "offline" });
    await vi.waitFor(() => expect(useDetails.getState().details).toHaveLength(2));
    expect(chat.sent.map((s) => s.type)).toEqual(["get", "change", "get"]);
  });

  it("reads the list again when the detail was gone already", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true }), detail(1)]);
    await useDetails.getState().load();
    chat.answer = (sent) => (sent.type === "change" ? refused(sent.opId, "unknown") : listed(sent.opId, [detail(0, { primary: true })]));
    expect(await useDetails.getState().change({ op: "remove", id: detail(1).id })).toEqual({ ok: false, failure: "unknown" });
    await vi.waitFor(() => expect(useDetails.getState().details).toHaveLength(1));
  });

  it("sends changes one at a time, in the order they were asked", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    const order: string[] = [];
    chat.answer = (sent) => {
      order.push((sent.change as { op: string; id?: string }).id ?? "put");
      return listed(sent.opId, []);
    };
    await Promise.all([
      useDetails.getState().change(put),
      useDetails.getState().change({ op: "primary", id: detail(0).id }),
      useDetails.getState().change({ op: "remove", id: detail(0).id }),
    ]);
    expect(order).toEqual(["put", detail(0).id, detail(0).id]);
  });

  it("replaces the held list with the one pushed without an ask, and ignores a push that is not that", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    const chatLike = { onJournal: (listener: (event: JournalEvent) => void) => (chat.listeners.add(listener), () => chat.listeners.delete(listener)) };
    const unlink = linkDetails(chatLike as unknown as Parameters<typeof linkDetails>[0]);
    emit({ kind: "details", details: [detail(2, { primary: true }), detail(3)] });
    expect(useDetails.getState().details.map((d) => d.id)).toEqual([detail(2).id, detail(3).id]);
    // an answer to an ask is the ask's, not a push
    emit({ kind: "details", opId: "elsewhere", details: [] });
    expect(useDetails.getState().details).toHaveLength(2);
    // a push before the screen was ever opened is kept, so Settings can say how many
    useDetails.getState().reset();
    emit({ kind: "details", details: [detail(1, { primary: true })] });
    expect(useDetails.getState()).toMatchObject({ status: "ready" });
    expect(useDetails.getState().details).toHaveLength(1);
    unlink();
    expect(chat.listeners.size).toBe(0);
  });

  it("lets go of everything with the chat, and an answer to an earlier chat's ask is not kept for the next", async () => {
    chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
    await useDetails.getState().load();
    useDetails.getState().reset();
    expect(useDetails.getState()).toMatchObject({ status: "idle", details: [], busy: false });
    // an ask still out when the chat is let go is answered after it: the answer is not kept
    vi.useFakeTimers();
    chat.answer = undefined;
    const late = useDetails.getState().load();
    useDetails.getState().reset();
    emit(listed(chat.sent.at(-1)?.opId ?? "none", [detail(5)]));
    await vi.runAllTimersAsync();
    await late;
    vi.useRealTimers();
    expect(useDetails.getState().details).toEqual([]);
  });

  describe("the people they book for", () => {
    const mia: BookFor = { id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: AT };
    const hers = detail(2, { type: "id", value: "P7654321", label: "Passport", for: mia.id });
    const withPeople = (opId: string, details: Detail[], people: BookFor[]): JournalEvent => ({ kind: "details", opId, details, people });

    it("keeps the people with the list it reads, and none from a Sylo that does not send them", async () => {
      chat.answer = ({ opId }) => withPeople(opId, [detail(0, { primary: true }), hers], [mia]);
      await useDetails.getState().load();
      expect(useDetails.getState().people).toEqual([mia]);
      // every detail is kept, and the person's own are the ones every view of theirs reads: a detail kept for Mia is never among them
      expect(useDetails.getState().kept).toHaveLength(2);
      expect(useDetails.getState().details.map((each) => each.for)).toEqual([undefined]);
      useDetails.getState().reset();
      chat.answer = ({ opId }) => listed(opId, [detail(0, { primary: true })]);
      await useDetails.getState().load();
      expect(useDetails.getState().people).toEqual([]);
    });

    it("replaces the people with each push", async () => {
      chat.answer = ({ opId }) => withPeople(opId, [hers], [mia]);
      await useDetails.getState().load();
      const unlink = linkDetails({
        onJournal: (listener: (event: JournalEvent) => void) => (chat.listeners.add(listener), () => chat.listeners.delete(listener)),
      } as never);
      emit({ kind: "details", details: [], people: [] });
      expect(useDetails.getState()).toMatchObject({ people: [], details: [] });
      unlink();
    });

    it("takes a person away as an op of the connection and keeps the list and people that come back", async () => {
      chat.answer = ({ opId }) => withPeople(opId, [detail(0, { primary: true }), hers], [mia]);
      await useDetails.getState().load();
      chat.answer = ({ opId }) => withPeople(opId, [detail(0, { primary: true })], []);
      const made = await useDetails.getState().removePerson(mia.id);
      expect(made.ok).toBe(true);
      expect(chat.sent.at(-1)).toMatchObject({ type: "change", change: { op: "person_remove", id: mia.id } });
      expect(useDetails.getState()).toMatchObject({ people: [] });
      expect(useDetails.getState().details.map((each) => each.value)).toEqual(["me0@example.com"]);
      // a refusal leaves what was held
      chat.answer = ({ opId }) => refused(opId, "unknown");
      expect((await useDetails.getState().removePerson("p-nobodyhere")).ok).toBe(false);
    });
  });
});

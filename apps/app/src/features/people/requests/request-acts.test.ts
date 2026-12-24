import { describe, expect, it } from "vitest";
import type { ActResult, CardAct } from "@/core/people/requests-client";
import { createRequestActs, RESTING } from "./request-acts.ts";

function world() {
  const sent: { id: string; act: CardAct; answer: (result: ActResult) => void }[] = [];
  const store = createRequestActs((id, act) => new Promise((answer) => sent.push({ id, act, answer })));
  return { sent, store, doing: (id: string) => store.getState().doing.get(id) ?? RESTING };
}

describe("what the person does with a card", () => {
  it("keeps the words of a reply that was refused, in the field still open, and says why until they type again", async () => {
    const { sent, store, doing } = world();
    store.getState().step("a", "reply");
    store.getState().draft("a", "I can on Friday");
    const act = store.getState().act("a", { act: "reply", text: "I can on Friday" });
    expect(doing("a")).toMatchObject({ busy: "reply", step: "reply" });
    sent[0]?.answer({ ok: false, code: "contact_changed" });
    expect(await act).toBe(false);
    expect(doing("a")).toEqual({ step: "reply", draft: "I can on Friday", busy: undefined, problem: "contact_changed" });
    store.getState().draft("a", "I can on Saturday");
    expect(doing("a").problem).toBeUndefined();
  });

  it("lets go of a card's words once its act was taken, and of no other card's", async () => {
    const { sent, store, doing } = world();
    store.getState().draft("a", "one");
    store.getState().draft("b", "two");
    const act = store.getState().act("a", { act: "not_now" });
    sent[0]?.answer({ ok: true });
    expect(await act).toBe(true);
    expect(doing("a")).toEqual(RESTING);
    expect(doing("b").draft).toBe("two");
  });

  it("sends one act at a time, and no reply without words", async () => {
    const { sent, store } = world();
    void store.getState().act("a", { act: "todo" });
    expect(await store.getState().act("a", { act: "not_now" })).toBe(false);
    expect(await store.getState().act("b", { act: "reply", text: "  \n" })).toBe(false);
    expect(sent.map((each) => each.act)).toEqual([{ act: "todo" }]);
  });

  it("keeps the words typed when the reply is put away", () => {
    const { store, doing } = world();
    store.getState().step("a", "reply");
    store.getState().draft("a", "half a tho");
    store.getState().step("a", undefined);
    expect(doing("a")).toMatchObject({ step: undefined, draft: "half a tho" });
  });
});

import { describe, expect, it, vi } from "vitest";
import { accountOf, flush } from "../../../core/people/test-contacts.ts";
import { canBlock, createRequestMenu, type MenuInput } from "./request-menu.ts";

const ACCOUNT = accountOf(1);
function world(over: Partial<MenuInput> = {}) {
  const calls = {
    list: vi.fn(() => Promise.resolve({ ok: true as const, entries: [{ account: ACCOUNT }] })),
    set: vi.fn(() => Promise.resolve({ ok: true as const })),
    contact: vi.fn(() => Promise.resolve({ ok: true as const })),
    account: vi.fn(() => Promise.resolve({ ok: true as const })),
  };
  const input = {
    account: ACCOUNT,
    contact: "c-1",
    syloLists: { list: calls.list, set: calls.set },
    people: { place: "phone", block: calls.contact },
    backend: { block: calls.account },
    ...over,
  } as unknown as MenuInput;
  return { calls, input, menu: createRequestMenu(input) };
}

describe("a card's menu", () => {
  it("reads whether they are muted, and mutes and unmutes at the person's Sylo", async () => {
    const { calls, menu } = world();
    menu.getState().start();
    await flush();
    expect(menu.getState().muted).toBe(true);
    await menu.getState().mute(false);
    expect(calls.set).toHaveBeenLastCalledWith({ list: "muted", op: "remove", account: ACCOUNT });
    expect(menu.getState()).toMatchObject({ muted: false, busy: undefined, error: undefined });
  });

  it("blocks a contact through the contact, which ends it, and someone who left by their account", async () => {
    const contact = world();
    expect(await contact.menu.getState().block()).toBe(true);
    expect(contact.calls.contact).toHaveBeenCalledWith("c-1");
    expect(contact.calls.account).not.toHaveBeenCalled();
    const former = world({ contact: undefined });
    expect(await former.menu.getState().block()).toBe(true);
    expect(former.calls.account).toHaveBeenCalledWith(ACCOUNT);
    expect(former.calls.contact).not.toHaveBeenCalled();
  });

  it("blocks nobody from a web device", async () => {
    const { calls, input, menu } = world({ people: { place: "web", block: vi.fn() } as never });
    expect(canBlock(input)).toBe(false);
    expect(await menu.getState().block()).toBe(false);
    expect(calls.account).not.toHaveBeenCalled();
  });

  it("says so when a mute or a block didn't go through, and stays up", async () => {
    const { menu } = world({
      syloLists: { list: () => Promise.reject(new Error("away")), set: () => Promise.reject(new Error("away")) },
      people: { place: "phone", block: () => Promise.resolve({ ok: false, code: "unavailable" }) },
    } as never);
    menu.getState().start();
    await menu.getState().mute(true);
    expect(menu.getState()).toMatchObject({ muted: false, busy: undefined });
    expect(menu.getState().error).toBeTruthy();
    menu.getState().ask(true);
    expect(menu.getState().error).toBeUndefined();
    expect(await menu.getState().block()).toBe(false);
    expect(menu.getState()).toMatchObject({ confirming: true, busy: undefined });
    expect(menu.getState().error).toBeTruthy();
  });
});

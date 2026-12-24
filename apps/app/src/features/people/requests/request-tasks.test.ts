// A contact's request in the person's own list (client protocol, rule 1173): whose it is and what they wrote are read from the card held as the row is drawn.
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { accountOf } from "../../../core/people/test-contacts.ts";
import { cardOf, idOf } from "../../../core/people/test-requests.ts";
import { hookRoot } from "../../../fx/test-hook-root.ts";
import { type RequestDrawn, useRequestDrawn } from "./RequestInTasks.tsx";

const here = vi.hoisted(() => ({ deck: undefined as unknown }));
vi.mock("@/session/session", () => ({ useSession: (pick: (s: object) => unknown) => pick({ requests: here.deck }) }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/ui", () => ({ Button: () => null, Text: () => null }));
vi.mock("@/features/chat/cards/parts", () => ({ unbroken: (text: string) => text }));
vi.mock("react-native", () => ({ StyleSheet: { create: (styles: object) => styles } }));
vi.mock("./request-open", () => ({ openRequest: () => undefined }));

function drawn(thing: Parameters<typeof useRequestDrawn>[0]): RequestDrawn | undefined {
  let seen: RequestDrawn | undefined;
  const Probe = () => {
    seen = useRequestDrawn(thing);
    return null;
  };
  const root = hookRoot();
  root.render(createElement(Probe));
  root.unmount();
  return seen;
}
const hold = (name?: string) => {
  const contacts = new Map(name === undefined ? [] : [[accountOf(1), { name }]]);
  here.deck = { state: createStore(() => ({ cards: new Map([[idOf(1), cardOf(1)]]), order: [], contacts, ranOut: 0, told: true })) };
};
afterEach(() => {
  here.deck = undefined;
});

describe("a contact's request in To Do", () => {
  it("says whose it is, with their words in quotes", () => {
    hold("Sam Lee");
    expect(drawn({ request: idOf(1) })).toEqual({ title: "Sam Lee’s request", words: "“Can you water the plants?”" });
  });

  it("keeps the name the person gave it, and the fixed words for someone who isn't a contact any more", () => {
    hold("Sam Lee");
    expect(drawn({ request: idOf(1), todo: { renamed: true } as never })?.title).toBeUndefined();
    hold();
    expect(drawn({ request: idOf(1) })?.title).toBeUndefined();
  });

  it("draws nothing of a card that isn't held, and nothing on the person's own", () => {
    hold("Sam Lee");
    expect(drawn({ request: idOf(2) })).toBeUndefined();
    expect(drawn({})).toBeUndefined();
    here.deck = undefined;
    expect(drawn({ request: idOf(1) })).toBeUndefined();
  });
});

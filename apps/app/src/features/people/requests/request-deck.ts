/**
 * The cards of one session, for every screen that draws one: what the person's Sylo told of them, the person's own contacts beside them, what is being done with each,
 * and this device's clock where a card runs out. One for each chat connection's life, made and let go with it (session/owner.ts), so a reply half written stands
 * while the person is in another chat or another tab, and is gone with the session. In memory alone.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PeopleContact } from "@/core/people/contact-store";
import type { ContactsClient } from "@/core/people/contacts-client";
import type { People } from "@/core/people/people";
import { type ItemReader, type ItemsRead, readReportItems } from "@/core/people/report-items";
import { type CardPlace, type HeldCards, inOrder, type RequestCard } from "@/core/people/request-cards";
import type { ActResult, CardAct, RequestsClient } from "@/core/people/requests-client";
import { createRequestActs, type RequestActsState } from "./request-acts";
import { nextExpiry, ranOutHere } from "./request-view";

export interface DeckState {
  readonly cards: HeldCards;
  /** What the cards' places are worked out from, oldest first: the same list until a card comes or goes. */
  readonly order: readonly CardPlace[];
  /** The person's contacts by account: their own copy of each name and photo. */
  readonly contacts: ReadonlyMap<string, PeopleContact>;
  /** When a card last ran out here: it moves then, and back where this device's clock was put back, and at no other time. */
  readonly ranOut: number;
  /** The person's Sylo told its cards on this session, none among them: contacts can send them here. */
  readonly told: boolean;
}

export interface RequestDeck {
  readonly state: StoreApi<DeckState>;
  readonly acts: StoreApi<RequestActsState>;
  /** The person's lists at their Sylo, for a mute. */
  readonly syloLists: Pick<ContactsClient, "list" | "set">;
  /** Reads the names from `people` until the returned function is called. */
  withPeople(people: Pick<People, "contacts" | "subscribe" | "account">): () => void;
  /** The signed items a report of `card` would hold, read so the person can be shown them (client protocol, rule 1174). Nothing is sent. */
  reportItems(card: RequestCard, part: "item" | "answer"): Promise<ItemsRead>;
  /** Reads older cards until the oldest held came no later than message `seq`, or none are left. Where a page didn't come, again once the connection is back. */
  backTo(seq: number): Promise<void>;
  /** Reads older cards until `id` is held; false where it isn't kept any more or can't be read now. */
  find(id: string): Promise<boolean>;
  /** The person left the chat: what they typed on a card that ended goes. A reply half written on one that waits stays. */
  leave(): void;
  dispose(): void;
}

/** The state read where there is no deck: no card, and none can come. */
export const NO_DECK: StoreApi<DeckState> = createStore<DeckState>()(() => ({
  cards: new Map(),
  order: [],
  contacts: new Map(),
  ranOut: 0,
  told: false,
}));

/** The longest a timer is set for; a card that runs out later is looked at again then. */
const LONGEST_WAIT_MS = 86_400_000;
/** How often this device's clock is read again while a card stands expired by it alone: a clock that ran fast and was put right shows the card open again. */
const CLOCK_AGAIN_MS = 60_000;

function orderOf(cards: HeldCards, was: readonly CardPlace[]): readonly CardPlace[] {
  const next = [...cards.values()].sort(inOrder);
  const same = next.length === was.length && next.every((card, i) => card.id === was[i]?.id && card.after === was[i]?.after);
  return same ? was : next.map(({ id, made, after }) => ({ id, made, after }));
}

function contactsOf(contacts: readonly PeopleContact[], was: DeckState["contacts"]): DeckState["contacts"] {
  // a contact read again as it was keeps its object, so its cards aren't drawn again
  const kept = (next: PeopleContact): PeopleContact => {
    const held = was.get(next.account);
    return held !== undefined && held.id === next.id && held.name === next.name && held.photo === next.photo ? held : next;
  };
  return new Map(contacts.map((contact) => [contact.account, kept(contact)]));
}

export function createRequestDeck(
  client: RequestsClient,
  syloLists: RequestDeck["syloLists"],
  { clock = () => Date.now(), reader }: { readonly clock?: () => number; readonly reader?: () => Promise<ItemReader> } = {},
): RequestDeck {
  const state = createStore<DeckState>()(() => ({
    cards: client.cards,
    order: orderOf(client.cards, []),
    contacts: new Map(),
    ranOut: clock(),
    told: client.synced > 0,
  }));
  const acts = createRequestActs((id: string, act: CardAct): Promise<ActResult> => client.act(id, act));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let account: (() => Promise<string | undefined>) | undefined;
  /** The message older cards are still to be read back to, where a page of them didn't come; and the sync it didn't come in. */
  let owed: number | undefined;
  let { synced } = client;
  const watch = () => {
    clearTimeout(timer);
    const [now, { cards, ranOut }] = [clock(), state.getState()];
    const next = nextExpiry(cards.values(), now);
    const out = ranOutHere(cards.values(), now);
    if (out !== undefined && out > ranOut) {
      state.setState({ ranOut: now });
    }
    const wait = Math.min(next === undefined ? LONGEST_WAIT_MS : next - now, out === undefined ? LONGEST_WAIT_MS : CLOCK_AGAIN_MS);
    if (next === undefined && wait === LONGEST_WAIT_MS) {
      return;
    }
    timer = setTimeout(() => {
      const at = clock();
      if (at < now || (next !== undefined && at >= next)) {
        state.setState({ ranOut: at });
      }
      watch();
    }, wait);
  };
  const stop = client.subscribe(() => {
    if (client.synced !== synced) {
      synced = client.synced;
      state.setState({ told: true });
      if (owed !== undefined) {
        void backTo(owed);
      }
    }
    const { cards } = client;
    const was = state.getState();
    if (cards === was.cards) {
      return;
    }
    acts.getState().keep(cards);
    state.setState({ cards, order: orderOf(cards, was.order) });
    watch();
  });
  watch();
  // one read at a time: two screens that want older cards at once wait for the same page
  let reading: Promise<boolean> | undefined;
  const older = (): Promise<boolean> => {
    reading ??= client.older().finally(() => {
      reading = undefined;
    });
    return reading;
  };
  /** Pages back until `enough`; false where the last page came and it still isn't, or a page didn't come. */
  const pageUntil = async (enough: () => boolean): Promise<boolean> => {
    while (!enough()) {
      const before = client.cards.size;
      if (!client.more || !(await older()) || client.cards.size === before) {
        return enough();
      }
    }
    return true;
  };
  const backTo = async (seq: number): Promise<void> => {
    const there = () => client.cards.size === 0 || Math.min(...[...client.cards.values()].map((card) => card.after)) < seq;
    owed = (await pageUntil(there)) || !client.more ? undefined : seq;
  };
  return {
    state,
    acts,
    syloLists,
    withPeople: (people) => {
      let live = true;
      account = () => people.account();
      let asked = 0;
      const read = () => {
        asked += 1;
        const mine = asked;
        void people.contacts().then(
          (answer) => {
            if (live && mine === asked && answer.state === "ready") {
              state.setState({ contacts: contactsOf(answer.contacts, state.getState().contacts) });
            }
          },
          () => undefined,
        );
      };
      read();
      const unsubscribe = people.subscribe(read);
      return () => {
        live = false;
        account = undefined;
        unsubscribe();
      };
    },
    reportItems: async (card, part) => {
      const [read, own, core] = await Promise.all([client.evidence(card.id, part), account?.(), reader?.()]);
      return read.ok && own !== undefined && core !== undefined ? readReportItems(core, read.items, { card, part, own }) : { ok: false };
    },
    backTo,
    find: (id) => pageUntil(() => client.cards.has(id)),
    leave: () => {
      const [now, { cards }, { doing, keep }] = [clock(), state.getState(), acts.getState()];
      const stays = (id: string) => cards.get(id)?.way === "out" || waitsForYou(cards.get(id), now) || doing.get(id)?.busy !== undefined;
      keep({ has: stays });
    },
    dispose: () => {
      clearTimeout(timer);
      stop();
      client.dispose();
      acts.getState().keep(new Map());
      state.setState({ cards: new Map(), order: [], contacts: new Map(), told: false });
    },
  };
}

/** Whether a card waits for the person's answer, by this device's clock. */
export function waitsForYou(card: RequestCard | undefined, now: number): boolean {
  return card?.way === "in" && card.state === "open" && card.kind !== "other" && (card.exp === undefined || card.exp > now);
}

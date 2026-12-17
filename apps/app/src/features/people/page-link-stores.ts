/**
 * What the Mepedia links do, apart from what they draw (./page-link.ts): one store per use, over the People object (core/people/people.ts), so
 * a test can drive each with the real object. Each starts with what shows it (`start`, which gives its stop) where it reads, and, once
 * stopped, changes nothing more.
 *
 * - The one-time offer ("Is this the Jack on your Jack Smith page?"), after joining and for a new contact: Yes links the page; Not this one
 *   asks about the next page, and after the last marks the question asked; Skip marks it asked at once. Asked once on every device of the
 *   person's, whatever the answer. An app prompt alone: no chat message, and the contact is never told.
 * - The chip on a person page ("Your contact · Jack"): the contact linked to it, read and re-read; Unlink.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ContactsRead, People, PeopleContact } from "@/core/people/people";
import type { PersonPage } from "./page-link";
import { PAGE_WORDS } from "./page-link-words";
import type { Say } from "./people-stores";
import { changeProblem } from "./people-words";

const quiet: Say = () => undefined;

// ── the one-time offer

export interface PageOfferState {
  /** Which of the pages the question is about now. */
  readonly at: number;
  readonly busy: boolean;
  /** Answered: the offer goes. */
  readonly done: boolean;
  readonly error: string | undefined;
  yes(): Promise<void>;
  notThis(): Promise<void>;
  skip(): Promise<void>;
}

export function createPageOffer(
  people: People,
  contactId: string,
  candidates: readonly PersonPage[],
  { say = quiet }: { readonly say?: Say } = {},
): StoreApi<PageOfferState> {
  return createStore<PageOfferState>()((set, get) => {
    /** Runs one answer: `link` first where there is one, then the question marked asked. */
    const answer = async (link: PersonPage | undefined): Promise<void> => {
      if (get().busy || get().done) return;
      set({ busy: true, error: undefined });
      if (link !== undefined) {
        const linked = await people.linkPage(contactId, link.ref).catch(() => ({ ok: false, code: "failed" }) as const);
        if (!linked.ok) {
          const text = changeProblem(linked.code);
          set({ busy: false, error: text });
          say(text, { assertive: true });
          return;
        }
      }
      // whatever the answer, the question doesn't come back; a mark that didn't go through asks again another time, which is all it costs
      await people.markAsked(contactId, "page").catch(() => undefined);
      set({ busy: false, done: true });
      if (link !== undefined) say(PAGE_WORDS.linked(link.name));
    };
    return {
      at: 0,
      busy: false,
      done: false,
      error: undefined,
      yes: () => answer(candidates[get().at]),
      notThis: async () => {
        if (get().busy || get().done) return;
        if (get().at + 1 < candidates.length) {
          set({ at: get().at + 1, error: undefined });
          return;
        }
        await answer(undefined);
      },
      skip: () => answer(undefined),
    };
  });
}

// ── the chip on a person page

export interface PageChipState {
  /** The contacts as last read: the records alone (People `contacts`), never the whole People page's read. */
  readonly read: ContactsRead | undefined;
  readonly busy: boolean;
  readonly error: string | undefined;
  start(): () => void;
  unlink(contactId: string): Promise<void>;
}

/** Whether two reads show the same: the same contacts with the same page links and names. */
function sameRead(a: ContactsRead | undefined, b: ContactsRead): boolean {
  if (a === undefined || a.state !== b.state) return false;
  if (a.state === "problem" || b.state === "problem") return a.state === "problem" && b.state === "problem" && a.code === b.code;
  const face = (read: { readonly contacts: readonly PeopleContact[] }) =>
    JSON.stringify(read.contacts.map((each) => [each.id, each.page, each.name, each.creature, each.made]));
  return a.canChange === b.canChange && face(a) === face(b);
}

export function createPageChip(people: People, { say = quiet }: { readonly say?: Say } = {}): StoreApi<PageChipState> {
  let live = false;
  // the contacts stamp the last read was made at: a change notice that didn't move it reads nothing again
  let readAt = -1;
  return createStore<PageChipState>()((set, get) => {
    const put = (next: Partial<PageChipState>) => {
      if (live) set(next);
    };
    const read = async (always: boolean) => {
      const stamp = people.contactsStamp();
      if (!always && stamp === readAt) return;
      readAt = stamp;
      const next = await people.contacts().catch((): ContactsRead => ({ state: "problem", code: "failed" }));
      const held = get().read;
      if (!live || (next.state === "problem" && held?.state === "ready") || sameRead(held, next)) return;
      set({ read: next });
    };
    return {
      read: undefined,
      busy: false,
      error: undefined,
      start: () => {
        live = true;
        void read(true);
        const unsubscribe = people.subscribe(() => void read(false));
        return () => {
          live = false;
          unsubscribe();
        };
      },
      unlink: async (contactId) => {
        if (get().busy) return;
        put({ busy: true, error: undefined });
        const done = await people.linkPage(contactId, undefined).catch(() => ({ ok: false, code: "failed" }) as const);
        put({ busy: false });
        if (done.ok) {
          if (live) say(PAGE_WORDS.unlinked());
          return;
        }
        const text = changeProblem(done.code);
        put({ error: text });
        if (live) say(text, { assertive: true });
      },
    };
  });
}

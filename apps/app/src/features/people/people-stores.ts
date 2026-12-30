/**
 * What the People pages do, apart from what they draw: one store per visit to a page, over the People object (core/people/people.ts), so a
 * test can drive each with the real object. Each store starts with its page (`start`, which gives its stop) and, once stopped, changes
 * nothing more: a read or an answer that comes after the page closed is dropped. What a page says aloud goes through `say` (the screens
 * pass the app's announcer).
 *
 * - The People page: the read, re-read whenever the object says something changed; the notices shown, let go when the page closes; Invite
 *   someone (the link handed to `share` alone); Cancel on an invite; Not them and OK.
 * - A contact's page: the read and the safety code's digits; the label, shown at once and put back when the change fails; Remove and Block,
 *   each asked once.
 * - My card: the card read, the name from the profile until the person types, the birthday from Personal info once it's read; Save.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import { CARD_CREATURES, type CardCreature, type ContactKeys, drawnCreature } from "@/core/people/contact-store";
import type { Label } from "@/core/people/link-records";
import { cardNameProblem, type MyCard, type MyPhoto, type People, type PeopleView, type SafetyCode } from "@/core/people/people";
import { groupsFollowPeople } from "@/features/people-chats/groups-follow-people";
import { INVITE_WORDS } from "./invite-words";
import { PAGE_WORDS } from "./page-link-words";
import { cardBirthday } from "./people-model";
import { cardProblem, changeProblem, inviteProblem, PEOPLE_WORDS, photoProblem } from "./people-words";
import type { EncodePhoto } from "./photo-choose";

export type Say = (text: string, options?: { readonly assertive?: boolean }) => void;
const quiet: Say = () => undefined;

type Answer = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** A failure as the code an answer would carry. */
function thrown(): Answer {
  return { ok: false, code: "failed" };
}

/** Reads `people` into `view`, keeping a list already shown while a later read fails; nothing once `live()` is false. */
async function readInto(people: People, live: () => boolean, set: (view: PeopleView) => void, held: () => PeopleView | undefined): Promise<void> {
  const next = await people.load().catch((): PeopleView => ({ state: "problem", code: "failed" }));
  if (!live() || (next.state === "problem" && held()?.state === "ready")) {
    return;
  }
  set(next);
}

// ── the People page

export interface PeopleActs {
  readonly inviting: boolean;
  readonly inviteError: string | undefined;
  /** What Invite someone waits on: the person's card first (a sheet that leads to My card), or the updated Terms (their sheet). */
  readonly inviteStep: "card" | "terms" | undefined;
  /** The row (a contact's or an invite's id) whose change is on its way, and the row whose change didn't go through. */
  readonly busy: string | undefined;
  readonly failed: { readonly id: string; readonly text: string } | undefined;
}

export const RESTING: PeopleActs = { inviting: false, inviteError: undefined, inviteStep: undefined, busy: undefined, failed: undefined };

export interface PeoplePageState {
  readonly view: PeopleView | undefined;
  readonly acts: PeopleActs;
  start(): () => void;
  again(): void;
  invite(): Promise<void>;
  /** The Terms sheet's Continue: the agreement recorded, then the invite made again. */
  termsContinue(): Promise<void>;
  /** Puts away the card or Terms sheet. */
  closeStep(): void;
  cancelInvite(id: string): Promise<void>;
  notThem(id: string, name: string): Promise<void>;
  ok(id: string): Promise<void>;
}

export function createPeoplePage(
  people: People,
  {
    share,
    acceptTerms = async () => false,
    say = quiet,
  }: {
    /** The phone's share sheet, given the link and a short line to go with it. */
    readonly share: (url: string, line: string) => Promise<void>;
    /** Records the updated Terms (features/people/terms.ts), for an invite refused `terms_required`. */
    readonly acceptTerms?: () => Promise<boolean>;
    readonly say?: Say;
  },
): StoreApi<PeoplePageState> {
  let live = false;
  return createStore<PeoplePageState>()((set, get) => {
    const read = () =>
      readInto(
        people,
        () => live,
        (view) => set({ view }),
        () => get().view,
      );
    const acts = (next: Partial<PeopleActs>) => {
      if (live) set({ acts: { ...get().acts, ...next } });
    };
    const change = async (id: string, run: () => Promise<Answer>, done?: string): Promise<void> => {
      if (get().acts.busy !== undefined) return;
      acts({ busy: id, failed: undefined });
      const answer = await run().catch(thrown);
      if (answer.ok) {
        acts({ busy: undefined });
        if (done !== undefined && live) say(done);
        return;
      }
      const text = changeProblem(answer.code);
      acts({ busy: undefined, failed: { id, text } });
      if (live) say(text, { assertive: true });
    };
    return {
      view: undefined,
      acts: RESTING,
      start: () => {
        live = true;
        void read();
        const unsubscribe = people.subscribe(() => void read());
        return () => {
          live = false;
          unsubscribe();
          // each notice is said once: the ones shown are let go as the page closes
          const view = get().view;
          for (const notice of view?.state === "ready" ? view.notices : []) {
            void people.dismiss(notice).catch(() => undefined);
          }
        };
      },
      again: () => {
        set({ view: undefined });
        void read();
      },
      invite: async () => {
        if (get().acts.inviting) return;
        const view = get().view;
        // no card yet: the sheet that leads to My card, before anything is made
        if (view?.state === "ready" && view.myCard === undefined) {
          acts({ inviteStep: "card", inviteError: undefined });
          return;
        }
        acts({ inviting: true, inviteError: undefined, inviteStep: undefined });
        const made = await people.makeInvite().catch(thrown);
        if (!made.ok) {
          if (made.code === "no_card" || made.code === "terms_required") {
            acts({ inviting: false, inviteStep: made.code === "no_card" ? "card" : "terms" });
            return;
          }
          const text = inviteProblem(made.code);
          acts({ inviting: false, inviteError: text });
          if (live) say(text, { assertive: true });
          return;
        }
        acts({ inviting: false });
        // the link goes to the phone's own share sheet and nowhere else (rule 16); a sheet put away leaves the invite open, with Cancel below
        if (live && "url" in made) await share(made.url, INVITE_WORDS.shareLine()).catch(() => undefined);
      },
      termsContinue: async () => {
        if (get().acts.inviteStep !== "terms") return;
        acts({ inviteStep: undefined });
        const agreed = await acceptTerms().catch(() => false);
        if (!agreed) {
          const text = PEOPLE_WORDS.failed();
          acts({ inviteError: text });
          if (live) say(text, { assertive: true });
          return;
        }
        await get().invite();
      },
      closeStep: () => acts({ inviteStep: undefined }),
      cancelInvite: (id) => change(id, () => people.cancelInvite(id)),
      notThem: (id, name) => change(id, () => people.notThem(id), PEOPLE_WORDS.saidNotThem(name)),
      ok: (id) => change(id, () => people.markAsked(id, "accepted")),
    };
  });
}

// ── a contact's page

export type ContactAct = "remove" | "block";

export interface ContactPageState {
  readonly view: PeopleView | undefined;
  /** The safety code's read: its digits, or why there are none. */
  readonly code: SafetyCode | undefined;
  /** The label the person just chose, shown until the read has it; put back when the change fails. */
  readonly label: Label | undefined;
  readonly confirming: ContactAct | undefined;
  readonly busy: ContactAct | "label" | "page" | "disc" | undefined;
  readonly error: string | undefined;
  /** Removed or blocked from here: the page goes back. */
  readonly left: boolean;
  /** The Mepedia page picker is up. */
  readonly picking: boolean;
  start(): () => void;
  again(): void;
  setLabel(label: Label): Promise<void>;
  /** Hides their photo on the person's own devices, or shows it again. */
  hidePhoto(hide: boolean): Promise<void>;
  pick(open: boolean): void;
  /** Links the Mepedia page of `ref` (./page-link.ts `pageRef`), or unlinks it with `undefined`: the page itself never changes. */
  linkPage(ref: string | undefined, page?: string): Promise<void>;
  ask(act: ContactAct | undefined): void;
  confirm(act: ContactAct, name: string): Promise<void>;
}

export function createContactPage(people: People, id: string, { say = quiet }: { readonly say?: Say } = {}): StoreApi<ContactPageState> {
  let live = false;
  let coded = false;
  let keys: ContactKeys | undefined;
  return createStore<ContactPageState>()((set, get) => {
    const put = (next: Partial<ContactPageState>) => {
      if (live) set(next);
    };
    const readCode = async () => {
      coded = true;
      const code = await people.safetyCode(id).catch((): SafetyCode => ({ ok: false, code: "failed" }));
      put({ code });
    };
    const read = () =>
      readInto(
        people,
        () => live,
        (view) => {
          set({ view });
          const contact = view.state === "ready" ? view.contacts.find((each) => each.id === id) : undefined;
          // the digits are read once the contact is there, and again when their keys changed: they're of the keys the contact has now
          if (contact !== undefined && (!coded || (keys !== undefined && contact.keys !== keys))) void readCode();
          keys = contact?.keys ?? keys;
        },
        () => get().view,
      );
    const failed = (code: string) => {
      const text = changeProblem(code);
      put({ error: text });
      if (live) say(text, { assertive: true });
    };
    return {
      view: undefined,
      code: undefined,
      label: undefined,
      confirming: undefined,
      busy: undefined,
      error: undefined,
      left: false,
      picking: false,
      start: () => {
        live = true;
        void read();
        const unsubscribe = people.subscribe(() => void read());
        return () => {
          live = false;
          unsubscribe();
        };
      },
      again: () => {
        set({ view: undefined });
        void read();
      },
      pick: (open) => {
        if (get().busy === "page") return;
        put({ picking: open, error: undefined });
      },
      linkPage: async (ref, page) => {
        if (get().busy !== undefined) return;
        put({ busy: "page", error: undefined });
        const answer = await people.linkPage(id, ref).catch(thrown);
        put({ busy: undefined });
        if (!answer.ok) {
          failed(answer.code);
          return;
        }
        put({ picking: false });
        // the one-time offer isn't made for a contact the person linked by hand
        if (ref !== undefined) await people.markAsked(id, "page").catch(() => undefined);
        if (live) say(ref === undefined ? PAGE_WORDS.unlinked() : PAGE_WORDS.linked(page ?? ""));
      },
      setLabel: async (label) => {
        if (get().busy !== undefined) return;
        const was = get().label;
        put({ label, busy: "label", error: undefined });
        const answer = await people.setLabel(id, label).catch(thrown);
        put({ busy: undefined });
        if (!answer.ok) {
          put({ label: was });
          failed(answer.code);
        }
      },
      hidePhoto: async (hide) => {
        if (get().busy !== undefined) return;
        put({ busy: "disc", error: undefined });
        const answer = await people.hidePhoto(id, hide).catch(thrown);
        put({ busy: undefined });
        if (!answer.ok) failed(answer.code);
        else if (live) say(hide ? PEOPLE_WORDS.photoHidden() : PEOPLE_WORDS.photoShown());
      },
      ask: (act) => put({ confirming: act, error: undefined }),
      confirm: async (act, name) => {
        if (get().busy !== undefined) return;
        put({ busy: act, error: undefined });
        const answer = await (act === "remove" ? people.remove(id) : people.block(id)).catch(thrown);
        put({ busy: undefined });
        if (answer.ok) {
          put({ confirming: undefined, left: true });
          if (live) say(act === "remove" ? PEOPLE_WORDS.removed(name) : PEOPLE_WORDS.blocked(name));
          // a block, or a contact gone: invites and folded messages in the person's groups follow
          groupsFollowPeople();
          return;
        }
        failed(answer.code);
      },
    };
  });
}

// ── My card

export interface CardForm {
  readonly name: string;
  readonly creature: CardCreature;
  readonly shareBirthday: boolean;
}

/** Personal info's birthday as the page knows it: not read yet, or read (with or without one). */
export type DetailsBirthday = { readonly ready: false } | { readonly ready: true; readonly value: string | undefined };

export interface CardPageState {
  /** The card as kept, once read. */
  readonly kept: MyCard | undefined | "reading";
  readonly form: CardForm;
  /** Whether the person typed a name: then nothing read later replaces it. */
  readonly typed: boolean;
  readonly details: DetailsBirthday;
  readonly nameError: string | undefined;
  readonly error: string | undefined;
  readonly saving: boolean;
  readonly saved: boolean;
  readonly code: SafetyCode | undefined;
  /** The person's own account, once read: what their disc's gradient is picked by; empty when it couldn't be, so there is a disc all the same. */
  readonly account: string | undefined;
  /** Their photo and whether this device changes it, once read; a change under way; and what went wrong with one. */
  readonly photo: MyPhoto | undefined;
  readonly photoBusy: boolean;
  readonly photoError: string | undefined;
  start(): () => void;
  /** The profile's name and creature, as they're known: they fill the form until the card is read or the person typed. */
  profile(name: string | undefined, creature: string): void;
  heard(details: DetailsBirthday): void;
  change(form: CardForm): void;
  save(): Promise<void>;
  /** Asks for a picture with `choose` and saves it as their photo, at once: Save is for the rest of the card. */
  changePhoto(choose: () => Promise<EncodePhoto | undefined>): Promise<void>;
  removePhoto(): Promise<void>;
}

/** The birthday a share sends: Personal info's once it's read (none there, none sent); before that, the one the card already shares. */
export function shownBirthday(state: Pick<CardPageState, "details" | "kept">): string | undefined {
  if (state.details.ready) {
    return cardBirthday(state.details.value);
  }
  return typeof state.kept === "object" ? state.kept.birthday : undefined;
}

export function createCardPage(people: People, { say = quiet }: { readonly say?: Say } = {}): StoreApi<CardPageState> {
  let live = false;
  return createStore<CardPageState>()((set, get) => {
    const put = (next: Partial<CardPageState>) => {
      if (live) set(next);
    };
    const readPhoto = async () => {
      const photo = await people.myPhoto().catch(() => undefined);
      if (photo !== undefined) put({ photo });
    };
    /** One change of the photo at a time; `encode` undefined takes it away. */
    const keepPhoto = async (ask: () => Promise<{ readonly encode: EncodePhoto | undefined } | undefined>) => {
      if (get().photoBusy) return;
      put({ photoBusy: true, photoError: undefined });
      let answer: Answer | undefined;
      let removed = false;
      try {
        const asked = await ask();
        // the chooser was closed with nothing chosen
        if (asked !== undefined) {
          removed = asked.encode === undefined;
          answer = await people.setMyPhoto(asked.encode).catch(thrown);
        }
      } catch {
        answer = { ok: false, code: "unreadable_photo" };
      }
      if (answer?.ok === true) await readPhoto();
      const text = answer?.ok === false ? photoProblem(answer.code) : undefined;
      put({ photoBusy: false, photoError: text });
      if (!live || answer === undefined) return;
      if (text !== undefined) say(text, { assertive: true });
      else say(removed ? PEOPLE_WORDS.photoRemoved() : PEOPLE_WORDS.photoSaved());
    };
    return {
      kept: "reading",
      form: { name: "", creature: CARD_CREATURES[0], shareBirthday: false },
      typed: false,
      details: { ready: false },
      nameError: undefined,
      error: undefined,
      saving: false,
      saved: false,
      code: undefined,
      account: undefined,
      photo: undefined,
      photoBusy: false,
      photoError: undefined,
      start: () => {
        live = true;
        void readPhoto();
        void people.myCard().then(
          (card) => {
            const { form, typed } = get();
            put({
              kept: card,
              ...(card === undefined
                ? {}
                : { form: { name: typed ? form.name : card.name, creature: drawnCreature(card.creature), shareBirthday: card.birthday !== undefined } }),
            });
          },
          () => put({ kept: undefined }),
        );
        void people.account().then(
          (account) => put({ account: account ?? "" }),
          () => put({ account: "" }),
        );
        void people.ownSafetyCode().then(
          (code) => put({ code }),
          () => put({ code: { ok: false, code: "failed" } }),
        );
        return () => {
          live = false;
        };
      },
      profile: (name, creature) => {
        const { kept, typed, form } = get();
        // a card read gives the form its own words; until then (and with no card) the profile's, unless the person typed
        if (typeof kept === "object") return;
        put({
          form: { ...form, name: typed || name === undefined ? form.name : name, creature: kept === "reading" ? drawnCreature(creature) : form.creature },
        });
      },
      heard: (details) => put({ details }),
      change: (form) => {
        const typed = get().typed || form.name !== get().form.name;
        put({ form, typed, ...(get().nameError !== undefined && cardNameProblem(form.name) === undefined ? { nameError: undefined } : {}) });
      },
      changePhoto: (choose) =>
        keepPhoto(async () => {
          const encode = await choose();
          return encode === undefined ? undefined : { encode };
        }),
      removePhoto: () => keepPhoto(async () => ({ encode: undefined })),
      save: async () => {
        const state = get();
        if (state.saving) return;
        const problem = cardNameProblem(state.form.name);
        if (problem !== undefined) {
          const text = cardProblem(problem);
          put({ nameError: text });
          if (live) say(text, { assertive: true });
          return;
        }
        const birthday = shownBirthday(state);
        const share = state.form.shareBirthday && birthday !== undefined;
        put({ nameError: undefined, error: undefined, saving: true });
        const saved = await people
          .saveMyCard({ name: state.form.name, creature: state.form.creature, ...(share ? { birthday } : {}) })
          .catch((): { readonly ok: false; readonly code: string } => ({ ok: false, code: "failed" }));
        put({ saving: false });
        if (saved.ok) {
          put({ saved: true });
          if (live) say(PEOPLE_WORDS.saved());
          return;
        }
        const text = cardProblem(saved.code);
        put({ error: text });
        if (live) say(text, { assertive: true });
      },
    };
  });
}

/**
 * An invite opened (`/i`, design §7.4), apart from what the screen draws: one store per visit, over the People object, so a test drives it with
 * the real object. The link is held here, in memory, until the look has read it; the look (which holds the invite's secret) until Join or the
 * page closes. Nothing after `stop` changes the page.
 *
 *   open(link) → reading → ready (a name, every check passed) | a state that says why not
 *   join()     → joining → joined → the one-time "How do you know Sam?" → done
 *                       ↘ terms → acceptTerms() → join() again
 *                       ↘ a state that says why not (Try again for the ones that may pass later)
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { PeopleContact } from "@/core/people/contact-store";
import type { Label } from "@/core/people/link-records";
import type { LinkLook, Look, People } from "@/core/people/people";
import { INVITE_WORDS } from "./invite-words";
import type { Say } from "./people-stores";

const quiet: Say = () => undefined;

/** Who the invite is from, once every check passed: what the page shows, and the look Join needs (never shown). */
export interface Inviter {
  /** Their account, base64url: what their disc's gradient is picked by, never shown. */
  readonly account: string;
  readonly name: string;
  readonly creature: string;
  /** Already linked with them: the page offers their contact page (its record id), when it's found. */
  readonly already: boolean;
  readonly contactId?: string;
  readonly look: Look;
}

export type InvitePhase =
  | { readonly kind: "empty" }
  | { readonly kind: "reading" }
  /** A link that isn't one to look at, or a look that showed no one: the state says why. */
  | { readonly kind: "refused"; readonly state: string }
  | { readonly kind: "ready"; readonly inviter: Inviter }
  | { readonly kind: "joining"; readonly inviter: Inviter }
  /** Join didn't go through: why, with the look kept for Try again. */
  | { readonly kind: "not_joined"; readonly inviter: Inviter; readonly state: string }
  /**
   * The updated Terms first: the Terms sheet is up. With `inviter`, for a Join refused `terms_required` (Continue joins again); without, for a
   * look refused it before anyone could be shown (rule 50: Continue looks again).
   */
  | { readonly kind: "terms"; readonly inviter?: Inviter }
  | { readonly kind: "joined"; readonly inviter: Inviter; readonly contact: PeopleContact; readonly asking: boolean };

export interface InviteOpenState {
  readonly phase: InvitePhase;
  /** The family question's answer on its way. */
  readonly answering: boolean;
  start(): () => void;
  open(link: string): Promise<void>;
  /** A state a link read as before any look (a link error kept by the router, `use_phone` on a computer). */
  refuse(state: string): void;
  join(): Promise<void>;
  /** The Terms sheet's Continue: the agreement recorded, then Join again; its Later: back to the invite. */
  termsContinue(): Promise<void>;
  termsLater(): void;
  /** The one-time "How do you know Sam?": a label, or none (Skip); either way it's never asked again. */
  answerFamily(label: Label | undefined): Promise<void>;
}

/**
 * The flow on a device with no People object, a browser logged in through a phone (`use_phone`) or a phone not signed in yet (`signed_out`):
 * every link reads as why it can't be opened here. The screen subscribes on start and then refuses the link itself; `openLink` answers the
 * same refusal should anything open one. No refused phase reaches any other call of People.
 */
export function createNoPeopleOpen(state: "use_phone" | "signed_out"): StoreApi<InviteOpenState> {
  const none: Pick<People, "subscribe" | "openLink"> = {
    subscribe: () => () => undefined,
    openLink: async () => ({ state }),
  };
  return createInviteOpen(none as People, { acceptTerms: async () => false });
}

export function createInviteOpen(
  people: People,
  { acceptTerms, say = quiet }: { readonly acceptTerms: () => Promise<boolean>; readonly say?: Say },
): StoreApi<InviteOpenState> {
  let live = false;
  // the link last looked at, for a look again after the Terms: in this visit's memory alone
  let last: string | undefined;
  // an agreement on its way: a second tap waits for it
  let agreeing = false;
  return createStore<InviteOpenState>()((set, get) => {
    const put = (phase: InvitePhase) => {
      if (live) set({ phase });
    };
    const inviterOf = async (look: LinkLook & { state: "ready" }): Promise<Inviter> => {
      let contactId: string | undefined;
      const account = encodeBase64url(look.look.inviter);
      if (look.already) {
        const view = await people.load().catch(() => undefined);
        contactId = view?.state === "ready" ? view.contacts.find((each) => each.account === account)?.id : undefined;
      }
      return { account, name: look.name, creature: look.creature, already: look.already, ...(contactId === undefined ? {} : { contactId }), look: look.look };
    };
    return {
      phase: { kind: "empty" },
      answering: false,
      start: () => {
        live = true;
        // a Join that needed the card first: once My card saved one, the button is Join again
        const unsubscribe = people.subscribe(() => {
          const phase = get().phase;
          if (phase.kind !== "not_joined" || phase.state !== "no_card") return;
          void people.myCard().then(
            (card) => {
              const now = get().phase;
              if (card !== undefined && now.kind === "not_joined" && now.state === "no_card") put({ kind: "ready", inviter: now.inviter });
            },
            () => undefined,
          );
        });
        return () => {
          live = false;
          unsubscribe();
        };
      },
      open: async (link) => {
        // a Join under way, or a join whose question is still to answer, isn't replaced by another link
        const now = get().phase;
        if (now.kind === "joining" || (now.kind === "joined" && now.asking)) return;
        last = link;
        put({ kind: "reading" });
        const look = await people.openLink(link).catch((): LinkLook => ({ state: "offline" }));
        if (look.state === "terms_required") {
          put({ kind: "terms" });
          return;
        }
        if (look.state !== "ready") {
          put({ kind: "refused", state: look.state });
          return;
        }
        const inviter = await inviterOf(look);
        put({ kind: "ready", inviter });
        if (live) say(INVITE_WORDS.invited(inviter.name));
      },
      refuse: (state) => put({ kind: "refused", state }),
      join: async () => {
        const phase = get().phase;
        if (phase.kind !== "ready" && phase.kind !== "not_joined" && phase.kind !== "terms") return;
        const { inviter } = phase;
        if (inviter === undefined) return;
        put({ kind: "joining", inviter });
        const joined = await people.join(inviter.look).catch(() => ({ state: "offline" }) as const);
        if (joined.state === "joined") {
          put({ kind: "joined", inviter, contact: joined.contact, asking: !joined.contact.asked.family });
          return;
        }
        put(joined.state === "terms_required" ? { kind: "terms", inviter } : { kind: "not_joined", inviter, state: joined.state });
      },
      termsContinue: async () => {
        const phase = get().phase;
        if (phase.kind !== "terms" || agreeing) return;
        agreeing = true;
        const agreed = await acceptTerms().catch(() => false);
        agreeing = false;
        if (!agreed) {
          put(phase.inviter === undefined ? { kind: "refused", state: "terms_failed" } : { kind: "not_joined", inviter: phase.inviter, state: "terms_failed" });
          return;
        }
        if (phase.inviter === undefined) {
          // the look was refused for the Terms: look again, now they're agreed
          if (last !== undefined) await get().open(last);
          return;
        }
        await get().join();
      },
      termsLater: () => {
        const phase = get().phase;
        if (phase.kind !== "terms") return;
        put(phase.inviter === undefined ? { kind: "refused", state: "terms_required" } : { kind: "ready", inviter: phase.inviter });
      },
      answerFamily: async (label) => {
        const phase = get().phase;
        if (phase.kind !== "joined" || !phase.asking || get().answering) return;
        if (live) set({ answering: true });
        const id = phase.contact.id;
        if (label !== undefined) {
          await people.setLabel(id, label).catch(() => undefined);
        }
        // asked once, on every device of the person's: whatever the answer, the question doesn't come back
        await people.markAsked(id, "family").catch(() => undefined);
        if (live) set({ answering: false, phase: { ...phase, asking: false, contact: { ...phase.contact, ...(label === undefined ? {} : { label }) } } });
      },
    };
  });
}

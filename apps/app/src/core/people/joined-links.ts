// The links this phone joined while the person's Sylo couldn't be asked, so that no pin of them is signed yet (the people spec, rule 51.1): in this phone's
// own storage, beside its furthest pins (./furthest-pins.ts), and nowhere else. To finish one is to sign a pin for an account that this phone looked at and
// the person tapped Join for. Any device of theirs could have written a record that says as much, one they have locked out since among them, and this phone
// would then vouch under their new identity for whomever that one chose (rule 35, step 6; crypto objects spec, rule 349). So no other device finishes it.
// One goes once it is finished or refused, when the person removes or blocks that contact here, when its record went or names another link, and with the
// furthest pins when the account is deleted or this phone leaves it. Signing out keeps this phone's storage, and the links with it, as it keeps the notes.
import type { DeviceStore } from "../platform/device-store.ts";
import { type CardFace, type ContactBody, count, face, member, parseContact, sizedText } from "./link-records.ts";

/** All that finishing a joined link takes. */
export interface JoinedLink {
  /** The inviter's account. */
  readonly account: string;
  /** The invite, its contact key and the inviter's first id from the link, b64u. */
  readonly invite: string;
  readonly key: string;
  readonly first: string;
  /** When the invite was redeemed, and when the person opened its link. */
  readonly made: number;
  readonly asked: number;
  /** The `rev` of the person's own card that the redemption carried, and the invite card. */
  readonly shown: number;
  readonly card: CardFace;
  /** The contact's record as it stood before, for one the person had already: it comes back where this link is refused. */
  readonly before?: ContactBody;
}

const KEY = "sylo.people.joining";

export class JoinedLinks {
  readonly #store: DeviceStore;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(store: DeviceStore) {
    this.#store = store;
  }

  /** Those of the account `me` (b64u) that wait, one for each inviter. It throws when they can't be read: then nobody knows whether one waits. */
  async of(me: string): Promise<readonly JoinedLink[]> {
    return (await this.#all()).get(me) ?? [];
  }

  /** Keeps `link`, in the place of an earlier one of the same inviter's. */
  keep(me: string, link: JoinedLink): Promise<void> {
    return this.#change(me, (links) => [...links.filter(({ account }) => account !== link.account), link]);
  }

  /** Lets go of the link of `account`'s that was joined by `made`: finished, refused, removed, or one that a later link took the place of. */
  drop(me: string, account: string, made: number = Number.POSITIVE_INFINITY): Promise<void> {
    return this.#change(me, (links) => links.filter((link) => link.account !== account || link.made > made));
  }

  /** The account `me` is deleted, or leaves this phone: every one of its links goes. */
  forget(me: string): Promise<void> {
    return this.#change(me, () => []);
  }

  async #all(): Promise<Map<string, readonly JoinedLink[]>> {
    const kept = parsed(await this.#store.get(KEY));
    const accounts = typeof kept === "object" && kept !== null ? Object.entries(kept) : [];
    return new Map(accounts.map(([me, links]) => [me, Array.isArray(links) ? links.flatMap(readLink) : []]));
  }

  #change(me: string, change: (links: readonly JoinedLink[]) => readonly JoinedLink[]): Promise<void> {
    return this.#queued(async () => {
      const all = await this.#all();
      const was = all.get(me) ?? [];
      const now = change(was);
      if (now.length === was.length && now.every((link, at) => link === was[at])) {
        return;
      }
      const kept = [...all].filter(([account]) => account !== me).concat(now.length === 0 ? [] : [[me, now]]);
      await (kept.length === 0 ? this.#store.delete(KEY) : this.#store.set(KEY, JSON.stringify(Object.fromEntries(kept))));
    });
  }

  /** One change of the store at a time, in order. */
  #queued(change: () => Promise<void>): Promise<void> {
    const done = this.#writing.then(change);
    this.#writing = done.catch(() => undefined);
    return done;
  }
}

function parsed(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
}

/** A link as kept, or none where a part of it is missing: one half read is never finished. */
function readLink(value: unknown): readonly JoinedLink[] {
  const [account, first, key] = [member(value, "account"), member(value, "first"), member(value, "key")].map((each) => sizedText(each, 32));
  const invite = sizedText(member(value, "invite"), 16);
  const [made, asked, shown] = [member(value, "made"), member(value, "asked"), member(value, "shown")].map(count);
  const card = face(member(value, "card"));
  if (account === undefined || first === undefined || key === undefined || invite === undefined || card === undefined) {
    return [];
  }
  if (made === undefined || asked === undefined || shown === undefined) {
    return [];
  }
  const before = parseContact(member(value, "before"));
  return [{ account, invite, key, first, made, asked, shown, card, ...(before === undefined ? {} : { before }) }];
}

// People: the app's one way to link two people (multiplayer phase 1; the people spec, rules 16 to 19, 22 to 24, 28, 29, 31 to 35 and 50 to
// 60), for the screens to build on. What a phone, the desktop app and a web device may each do is decided here and in each step: a phone
// makes invites, opens links, joins, completes links, answers "Not them" and edits the person's card; the desktop app also removes,
// blocks, labels, links pages and stops all sharing; a web device reads and shows, and changes nothing (rule 51). Your Sylo never calls
// any of it (rule 31): no command, tool or prompt reaches this object, and nothing it holds reaches a model.
//
// Behind `RELEASE.people`: off, `createPeople` gives nothing, so a production build does nothing here. Every step is serial: two taps,
// or a tap and the completion pass, never race over the same records.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { appLog } from "../diagnostics/app-log.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { randomBytes } from "../platform/random.ts";
import { cardNameProblem, isCardBirthday, publishCard, readMyCard, saveMyCard, syncCards } from "./cards.ts";
import { COMPLETE_EVERY_MS, completeLinks } from "./complete.ts";
import { type Changed, type ContactKeys, contactView, linkPage, markAsked, type PeopleContact, readContacts, setLabel } from "./contact-store.ts";
import type { ContactsChat, ContactsClient } from "./contacts-client.ts";
import { cancelInvite, type MadeInvite, makeInvite, type OpenInvite, openInvites } from "./invites.ts";
import { fullDevice, isStopping, type LinksContext, type LinksDevice, type PeoplePlace, refused } from "./link-context.ts";
import {
  BLOCKED_NAME_KIND,
  type CardFace,
  CONTACT_KIND,
  type ContactBody,
  changeRecords,
  type Kept,
  type Label,
  type MyCardBody,
  parseBlockedName,
  type Question,
  readKind,
} from "./link-records.ts";
import type { LinkRoutes } from "./links-backend.ts";
import { Outbox } from "./outbox.ts";
import { type PhotoPlace, setPhotoHidden, syncPhotos } from "./photo-boxes.ts";
import { PhotoViews, photoAddress, publishPhoto, readMyPhoto, saveMyPhoto } from "./photos.ts";
import { checkRedemptions, type Joined, join, type LinkLook, type Look, openLink } from "./redeem.ts";
import { blockContact, type Ended, type Notice, notThem, removeContact, rowsGone } from "./removal.ts";
import { contactSafetyCode, ownSafetyCode, type SafetyCode } from "./safety.ts";
import { type Stopped, stopAllSharing } from "./stop-sharing.ts";

export type { ContactKeys, Joined, LinkLook, Look, Notice, OpenInvite, PeopleContact, PeoplePlace, SafetyCode, Stopped };

/** The person's own card as My card shows it. */
export interface MyCard extends CardFace {
  /** The person's own account, base64url: what their disc's gradient is picked by, never shown. */
  readonly account: string;
  readonly rev: number;
  /** Their own photo as a data address, while they have one. */
  readonly photo?: string;
}

/** The person's own photo as My card shows it. */
export interface MyPhoto {
  /** Whether this device adds, changes and takes it away: a phone whose core has the photo operations (./photos.ts). */
  readonly canChange: boolean;
  readonly photo?: string;
}

/** What the People page shows (design §7.1): the person's card, contacts, open invites, a stop under way, and what to tell them. */
export type PeopleView =
  | {
      readonly state: "ready";
      readonly place: PeoplePlace;
      /** Whether this device links (a phone) and whether it changes anything at all (not a web device). */
      readonly canLink: boolean;
      readonly canChange: boolean;
      readonly myCard?: MyCard;
      readonly contacts: readonly PeopleContact[];
      /** Empty off a phone, which reads no invites. */
      readonly invites: readonly OpenInvite[];
      /** A stop of all sharing that didn't finish: the Sharing screen says "Some of it didn't finish. Try again". */
      readonly stopping: boolean;
      readonly notices: readonly Notice[];
    }
  | { readonly state: "problem"; readonly code: string };

/**
 * The contacts alone, for a screen that shows who is linked to what (a Mepedia page's chip): the person's own records and nothing else, no
 * invites, no card, no notices and no read of the Sylo's contacts list.
 */
export type ContactsRead =
  | { readonly state: "ready"; readonly canChange: boolean; readonly contacts: readonly PeopleContact[] }
  | { readonly state: "problem"; readonly code: string };

export interface People {
  readonly place: PeoplePlace;
  /** Starts what the app does on its own: finish a stop that didn't, complete links, read redemptions and cards, send what waits. Gives its stop. */
  start(): () => void;
  /** While the contacts list is on screen: completes links every 30 s (rule 51.2). Gives its stop. */
  watch(): () => void;
  /** Told whenever something the People page shows may have changed. */
  subscribe(listener: () => void): () => void;
  load(): Promise<PeopleView>;
  /** The contacts as the person's records hold them, and nothing more: see `ContactsRead`. */
  contacts(): Promise<ContactsRead>;
  /**
   * A number that moves whenever a step that may change the contacts ran (a link made or completed, a label, a page link, a removal, a
   * block, Not them, a stop): a screen that shows only contacts reads again when it moved, not on every change.
   */
  contactsStamp(): number;
  /** The person's own account, base64url, before they have a card too; undefined before this device is on it. Never shown. */
  account(): Promise<string | undefined>;
  myCard(): Promise<MyCard | undefined>;
  myPhoto(): Promise<MyPhoto>;
  /**
   * Saves the person's photo and sends it to their contacts. `encode` gives the picture as a JPEG at a quality from 0 to 1, asked again at a
   * lower one until it fits; without it the photo is taken away.
   */
  setMyPhoto(encode: ((quality: number) => Promise<Uint8Array | undefined>) | undefined): Promise<Changed>;
  /** Hides a contact's photo on the person's own devices, or shows it again. */
  hidePhoto(id: string, hide: boolean): Promise<Changed>;
  saveMyCard(face: CardFace): Promise<{ readonly ok: true; readonly rev: number } | { readonly ok: false; readonly code: string }>;
  makeInvite(): Promise<({ readonly ok: true } & MadeInvite) | { readonly ok: false; readonly code: string }>;
  cancelInvite(id: string): Promise<Changed>;
  openLink(url: string): Promise<LinkLook>;
  join(look: Look): Promise<Joined>;
  setLabel(id: string, label: Label): Promise<Changed>;
  /** Links a Mepedia page to a contact, or unlinks it with `undefined`. */
  linkPage(id: string, page: string | undefined): Promise<Changed>;
  markAsked(id: string, question: Question): Promise<Changed>;
  notThem(id: string): Promise<Ended>;
  remove(id: string): Promise<Ended>;
  block(id: string): Promise<Ended>;
  stopAllSharing(): Promise<Stopped>;
  /** The names kept for the blocked list (rule 59), by account. */
  blockedNames(): Promise<ReadonlyMap<string, { readonly name: string; readonly creature: string }>>;
  /** Forgets the name kept for a blocked account, once the person unblocked it: its `blocked-name` records go. A web device changes nothing. */
  forgetBlockedName(account: string): Promise<Changed>;
  ownSafetyCode(): Promise<SafetyCode>;
  safetyCode(id: string): Promise<SafetyCode>;
  /** Forgets a notice once the page showed it. */
  dismiss(notice: Notice): Promise<void>;
}

/** Checks for the My card form: why a name can't be a card's, and whether a birthday can. */
export { cardNameProblem, isCardBirthday };

type Later = (ms: number, run: () => void) => () => void;

const defaultLater: Later = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** The most notices kept for the page. */
const MOST_NOTICES = 20;

export interface PeopleInput {
  /** `RELEASE.people`: off, nothing is made. */
  readonly enabled: boolean;
  readonly place: PeoplePlace;
  readonly device: () => Promise<LinksDevice | undefined>;
  readonly reader: LinksContext["reader"];
  readonly routes: LinkRoutes;
  readonly blocks: LinksContext["blocks"];
  readonly records: LinksContext["records"];
  readonly person: LinksContext["person"];
  readonly firstId: LinksContext["firstId"];
  readonly setUp?: LinksContext["setUp"];
  readonly store: DeviceStore;
  readonly linkHost: string | undefined;
  /** Where this device keeps its contacts' photo boxes; left out, photos are neither read nor sent. */
  readonly photos?: PhotoPlace;
  /** The chat's contacts client, while there is one. */
  readonly client: () => Pick<ContactsClient, "set" | "list"> | undefined;
  /** The chat, to send what waits when a connection that speaks `contacts` opens. */
  readonly chat?: Pick<ContactsChat, "takesContacts" | "subscribe">;
  readonly now?: () => number;
  readonly random?: (bytes: number) => Uint8Array;
  readonly later?: Later;
}

function myCardOf(card: MyCardBody | undefined, account: Uint8Array, photo?: string): MyCard | undefined {
  return card === undefined
    ? undefined
    : {
        account: encodeBase64url(account),
        name: card.name,
        creature: card.creature,
        ...(card.birthday === undefined ? {} : { birthday: card.birthday }),
        rev: card.rev,
        ...(photo === undefined ? {} : { photo }),
      };
}

export function createPeople(input: PeopleInput): People | undefined {
  return input.enabled ? new PeopleCore(input) : undefined;
}

/** The most steps one asking for photos goes on for: enough for every contact Sylo allows, and an end whatever the backend answers. */
const PHOTO_STEPS = 60;

class PeopleCore implements People {
  readonly place: PeoplePlace;
  readonly #ctx: LinksContext;
  readonly #input: PeopleInput;
  readonly #later: Later;
  readonly #listeners = new Set<() => void>();
  readonly #views = new PhotoViews();
  /** Whether a step for the photos waits its turn already. */
  #photosAsked = false;
  #stopped = false;
  #run: Promise<unknown> = Promise.resolve();
  /** Each contact's keys as the Sylo's contacts list last said them, by account; and the read of that list under way. */
  #keys = new Map<string, ContactKeys>();
  #reading: Promise<void> | undefined;
  /** Moves with every step that may change the contacts (`contactsStamp`). */
  #stamp = 0;

  constructor(input: PeopleInput) {
    this.#input = input;
    this.place = input.place;
    this.#later = input.later ?? defaultLater;
    const outbox = new Outbox({
      store: input.store,
      key: async () => {
        const device = await input.device().catch(() => undefined);
        return device === undefined ? undefined : `sylo.people.outbox.${encodeBase64url(device.account())}`;
      },
      client: input.client,
      device: input.device,
      records: input.records,
    });
    this.#ctx = {
      device: input.device,
      reader: input.reader,
      place: input.place,
      routes: input.routes,
      blocks: input.blocks,
      records: input.records,
      person: input.person,
      outbox,
      store: input.store,
      linkHost: input.linkHost,
      ...(input.photos === undefined ? {} : { photos: input.photos }),
      firstId: input.firstId,
      ...(input.setUp === undefined ? {} : { setUp: input.setUp }),
      now: input.now ?? (() => Date.now()),
      random: input.random ?? randomBytes,
    };
  }

  #serial<T>(run: () => Promise<T>, changes = true): Promise<T> {
    const next = this.#run.then(run, run);
    this.#run = next.catch(() => undefined);
    if (changes) {
      void next.then(
        () => this.#tell(),
        () => this.#tell(),
      );
    }
    return next;
  }

  /** A step that may change the contacts, run in turn: the stamp moves before the page is told. */
  #contactsStep<T>(run: () => Promise<T>): Promise<T> {
    return this.#serial(async () => {
      try {
        return await run();
      } finally {
        this.#stamp += 1;
      }
    });
  }

  contactsStamp(): number {
    return this.#stamp;
  }

  contacts(): Promise<ContactsRead> {
    return this.#serial(async () => {
      const ctx = this.#ctx;
      const device = await ctx.reader();
      if (device === undefined) {
        return { state: "problem", code: "no_device" };
      }
      const [read, going] = await Promise.all([readContacts(device, ctx), ctx.outbox.going(CONTACT_KIND)]);
      if (!read.ok) {
        return { state: "problem", code: read.code };
      }
      const shown = going === "all" ? [] : read.value.filter((each) => !going.has(each.id));
      return { state: "ready", canChange: this.place !== "web", contacts: await this.#viewsOf(shown) };
    }, false);
  }

  #tell(): void {
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): () => void {
    let stopped = false;
    this.#stopped = false;
    void this.#contactsStep(() => this.#startup());
    const chat = this.#input.chat;
    let speaks = chat?.takesContacts ?? false;
    const unsubscribe = chat?.subscribe(() => {
      const now = chat.takesContacts;
      if (now && !speaks && !stopped) {
        // a Sylo that connected again, a computer that woke: what waits for it goes now, and a stop that waited on it finishes
        void this.#contactsStep(async () => {
          await this.#ctx.outbox.flush();
          const device = await this.#ctx.device();
          if (device !== undefined && (await isStopping(this.#ctx, device.account()))) {
            await stopAllSharing(this.#ctx, { resume: true });
          }
        });
      }
      speaks = now;
    });
    return () => {
      stopped = true;
      this.#stopped = true;
      unsubscribe?.();
    };
  }

  async #startup(): Promise<void> {
    const ctx = this.#ctx;
    await ctx.outbox.flush();
    const device = await ctx.device();
    if (device === undefined || this.place === "web") {
      return;
    }
    if (await isStopping(ctx, device.account())) {
      await stopAllSharing(ctx, { resume: true });
      return;
    }
    await this.#keep([...(await completeLinks(ctx)).notices, ...(await checkRedemptions(ctx)), ...(await rowsGone(ctx))]);
    if (this.place === "phone") {
      await syncCards(ctx);
      await publishCard(ctx);
      this.#photosDue();
    }
  }

  watch(): () => void {
    let stop: (() => void) | undefined;
    let ended = false;
    const tick = (): void => {
      stop = this.#later(COMPLETE_EVERY_MS, () => {
        void this.#contactsStep(async () => {
          const done = await completeLinks(this.#ctx);
          await this.#keep(done.notices);
          if (this.place === "phone") {
            await syncCards(this.#ctx);
            this.#photosDue();
          }
        }).finally(() => {
          if (!ended) {
            tick();
          }
        });
      });
    };
    void this.#contactsStep(async () => {
      await this.#keep((await completeLinks(this.#ctx)).notices);
    });
    tick();
    return () => {
      ended = true;
      stop?.();
    };
  }

  load(): Promise<PeopleView> {
    return this.#serial(async () => {
      const ctx = this.#ctx;
      const device = await ctx.reader();
      if (device === undefined) {
        return { state: "problem", code: "no_device" };
      }
      const [mine, myPhoto, contacts, going, notices, stopping] = await Promise.all([
        readMyCard(device, ctx),
        this.#myPhoto(device),
        readContacts(device, ctx),
        ctx.outbox.going(CONTACT_KIND),
        this.#notices(),
        isStopping(ctx, device.account()),
      ]);
      if (!contacts.ok) {
        return { state: "problem", code: contacts.code };
      }
      const invites = this.place === "phone" ? await openInvites(ctx) : undefined;
      const shown = going === "all" ? [] : contacts.value.filter((each) => !going.has(each.id));
      const myCard = myCardOf(mine.ok ? mine.kept?.body : undefined, device.account(), myPhoto.photo);
      const views = await this.#viewsOf(shown);
      this.#readKeys();
      return {
        state: "ready",
        place: this.place,
        canLink: this.place === "phone",
        canChange: this.place !== "web",
        ...(myCard === undefined ? {} : { myCard }),
        contacts: views.map((contact) => this.#withKeys(contact)),
        invites: invites?.ok === true ? invites.invites : [],
        stopping,
        notices,
      };
    }, false);
  }

  #withKeys(contact: PeopleContact): PeopleContact {
    const keys = this.#keys.get(contact.account);
    return keys === undefined ? contact : { ...contact, keys };
  }

  /** The contacts as the pages show them, the one linked last first, each with their photo where this device draws one. */
  async #viewsOf(contacts: readonly Kept<ContactBody>[]): Promise<PeopleContact[]> {
    const photos = await this.#views.read(this.#ctx, contacts);
    return contacts
      .map((kept) => {
        const shown = photos.get(kept.id);
        const photo = shown?.photo === undefined ? {} : { photo: shown.photo };
        return { ...contactView(kept), ...photo, ...(shown?.hidden === true ? { photoHidden: true as const } : {}) };
      })
      .sort((a, b) => b.made - a.made);
  }

  /** The person's own photo as a data address, read from their record on any device of theirs; `ok` false where it couldn't be read. */
  async #myPhoto(device: Pick<LinksDevice, "openRecord">): Promise<{ readonly ok: boolean; readonly photo?: string }> {
    const mine = this.#ctx.photos === undefined ? undefined : await readMyPhoto(device, this.#ctx);
    const jpeg = mine?.ok === true && mine.kept?.body.jpeg !== undefined ? decodeBase64url(mine.kept.body.jpeg) : undefined;
    return { ok: mine?.ok === true, ...(jpeg === undefined ? {} : { photo: photoAddress(jpeg) }) };
  }

  /**
   * Reads the contacts' new photos and sends the person's own to those owed it: a phone's. A step of its own, after the one that asked, so a tap
   * is answered first and nothing it did depends on this; a long list goes on in further steps, with a page's reads between them.
   */
  #photosDue(step = 1): void {
    if (this.place !== "phone" || this.#ctx.photos === undefined || this.#photosAsked) {
      return;
    }
    this.#photosAsked = true;
    void this.#serial(async () => {
      this.#photosAsked = false;
      const read = await syncPhotos(this.#ctx);
      if (read.changed) {
        this.#stamp += 1;
        this.#tell();
      }
      return (await publishPhoto(this.#ctx)) || read.more;
    }, false).then(
      (more) => {
        if (more && step < PHOTO_STEPS && !this.#stopped) {
          this.#photosDue(step + 1);
        }
      },
      () => appLog.record("people.links", { outcome: "failed", step: "photos", code: "failed" }),
    );
  }

  /**
   * Reads the Sylo's contacts list for each contact's keys, beside the page's read and never holding it up (a Sylo asleep answers late or
   * not at all): one read at a time, and the page is told when what it showed changed.
   */
  #readKeys(): void {
    const client = this.#input.client();
    if (client === undefined || this.#reading !== undefined) {
      return;
    }
    this.#reading = client
      .list("contacts")
      .then((read) => {
        if (!read.ok) {
          return;
        }
        const next = new Map<string, ContactKeys>();
        for (const entry of read.entries) {
          if (entry.state !== undefined) {
            next.set(entry.account, entry.state);
          }
        }
        const same = next.size === this.#keys.size && [...next].every(([account, keys]) => this.#keys.get(account) === keys);
        this.#keys = next;
        if (!same) {
          this.#tell();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.#reading = undefined;
      });
  }

  async account(): Promise<string | undefined> {
    const device = await this.#ctx.reader();
    return device === undefined ? undefined : encodeBase64url(device.account());
  }

  myCard(): Promise<MyCard | undefined> {
    return this.#serial(async () => {
      const device = await this.#ctx.reader();
      if (device === undefined) {
        return undefined;
      }
      const mine = await readMyCard(device, this.#ctx);
      return myCardOf(mine.ok ? mine.kept?.body : undefined, device.account());
    }, false);
  }

  myPhoto(): Promise<MyPhoto> {
    return this.#serial(async () => {
      const reader = await this.#ctx.reader();
      const mine = reader === undefined ? { ok: false } : await this.#myPhoto(reader);
      const device = this.place === "phone" && this.#ctx.photos !== undefined ? await this.#ctx.device() : undefined;
      return { canChange: mine.ok && device?.takesPhotos() === true, ...(mine.photo === undefined ? {} : { photo: mine.photo }) };
    }, false);
  }

  setMyPhoto(encode: ((quality: number) => Promise<Uint8Array | undefined>) | undefined) {
    return this.#serial(async () => {
      if (this.#ctx.photos === undefined) {
        return { ok: false, code: "old_app" } as const;
      }
      const saved = await saveMyPhoto(this.#ctx, encode);
      if (saved.ok) {
        this.#photosDue();
      }
      return saved;
    });
  }

  hidePhoto(id: string, hide: boolean) {
    return this.#contactsStep(() => setPhotoHidden(this.#ctx, id, hide));
  }

  saveMyCard(face: CardFace) {
    return this.#serial(async () => {
      const saved = await saveMyCard(this.#ctx, face);
      return saved.ok ? ({ ok: true, rev: saved.rev } as const) : saved;
    });
  }

  makeInvite() {
    return this.#serial(() => makeInvite(this.#ctx));
  }

  cancelInvite(id: string) {
    return this.#serial(() => cancelInvite(this.#ctx, id));
  }

  openLink(url: string) {
    return this.#serial(() => openLink(this.#ctx, url), false);
  }

  join(look: Look) {
    return this.#contactsStep(async () => {
      const joined = await join(this.#ctx, look);
      if (joined.state === "joined") {
        this.#photosDue();
      }
      return joined;
    });
  }

  setLabel(id: string, label: Label) {
    return this.#contactsStep(() => setLabel(this.#ctx, id, label));
  }

  linkPage(id: string, page: string | undefined) {
    return this.#contactsStep(() => linkPage(this.#ctx, id, page));
  }

  markAsked(id: string, question: Question) {
    return this.#contactsStep(async () => {
      const marked = await markAsked(this.#ctx, id, question);
      if (marked.ok && question === "accepted") {
        // the yes both photos waited for (rule 63)
        this.#photosDue();
      }
      return marked;
    });
  }

  notThem(id: string) {
    return this.#contactsStep(() => notThem(this.#ctx, id));
  }

  remove(id: string) {
    return this.#contactsStep(() => removeContact(this.#ctx, id));
  }

  block(id: string) {
    return this.#contactsStep(() => blockContact(this.#ctx, id));
  }

  stopAllSharing() {
    return this.#contactsStep(() => stopAllSharing(this.#ctx));
  }

  blockedNames() {
    return this.#serial(async () => {
      const device = await this.#ctx.reader();
      const read = device === undefined ? undefined : await readKind(device, this.#ctx.records, BLOCKED_NAME_KIND, parseBlockedName);
      const names = new Map<string, { readonly name: string; readonly creature: string }>();
      for (const kept of read?.ok === true ? read.value : []) {
        names.set(kept.body.account, { name: kept.body.name, creature: kept.body.creature });
      }
      return names;
    }, false);
  }

  forgetBlockedName(account: string): Promise<Changed> {
    return this.#serial(async () => {
      const device = await fullDevice(this.#ctx);
      if (refused(device)) {
        return device;
      }
      const read = await readKind(device, this.#ctx.records, BLOCKED_NAME_KIND, parseBlockedName);
      if (!read.ok) {
        return read;
      }
      const kept = read.value.filter((each) => each.body.account === account);
      const gone = await changeRecords(
        device,
        this.#ctx.records,
        kept.map((each) => ({ op: "delete" as const, kind: BLOCKED_NAME_KIND, id: each.id, version: each.version })),
      );
      return gone.ok ? { ok: true } : gone;
    });
  }

  ownSafetyCode() {
    return this.#serial(() => ownSafetyCode(this.#ctx), false);
  }

  safetyCode(id: string) {
    return this.#serial(() => contactSafetyCode(this.#ctx, id), false);
  }

  async #noticesKey(): Promise<string | undefined> {
    const device = await this.#ctx.reader().catch(() => undefined);
    return device === undefined ? undefined : `sylo.people.notices.${encodeBase64url(device.account())}`;
  }

  async #notices(): Promise<Notice[]> {
    const key = await this.#noticesKey();
    if (key === undefined) {
      return [];
    }
    try {
      const value: unknown = JSON.parse((await this.#input.store.get(key)) ?? "[]");
      return Array.isArray(value) ? (value as Notice[]) : [];
    } catch {
      return [];
    }
  }

  async #keep(notices: readonly Notice[]): Promise<void> {
    if (notices.length === 0) {
      return;
    }
    const key = await this.#noticesKey();
    if (key !== undefined) {
      await this.#input.store.set(key, JSON.stringify([...(await this.#notices()), ...notices].slice(-MOST_NOTICES)));
    }
  }

  dismiss(notice: Notice): Promise<void> {
    return this.#serial(async () => {
      const key = await this.#noticesKey();
      const kept = (await this.#notices()).filter((each) => !(each.at === notice.at && each.kind === notice.kind && each.name === notice.name));
      if (key !== undefined) {
        await this.#input.store.set(key, JSON.stringify(kept));
      }
    });
  }
}

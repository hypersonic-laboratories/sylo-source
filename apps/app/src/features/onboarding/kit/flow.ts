/**
 * The Emergency Kit on real recovery words: what the screen holds and does, apart from how it looks (EmergencyKit.tsx draws it on the
 * designed Kit). It drives src/core's Recovery (core/recovery/recovery.ts) as src/core's words screen does, `deviceProblem()`, `status()`,
 * `show()` and the shown words' `save()`, with one difference the design settled: on a first device the Kit is required, so there is no
 * "Not now". Where words can't be made here, it says so truly and goes on, never a dead end.
 *
 * "Save it for me" (where the phone has a credential store): offered once the words have been looked at, so the store is a second copy and never
 * the only one. The words go to the account first, as "I've saved it" does, and then to the store: the store never holds words the account may
 * not have taken, whatever happens to the network or the app in between. A store that then fails keeps the words on screen with a line (the
 * account has them: Try again writes the store only, "I've saved it" goes on).
 *
 *   checking ─┬─ no Recovery, or this phone couldn't make its device ─► cannot (a true sentence, Continue answers)
 *             ├─ the account has words ───────────────────────────────► answered at once (nothing shown)
 *             ├─ the backend couldn't say ────────────────────────────► unreachable (Try again reads it again)
 *             └─ none yet ─► the Kit: sealed ─peel─► making ─► open (fogged) ─seen─► "I've saved it" ─► saving ─► answered
 *                                                     │                                                  ├─ network: the same words, Try again
 *                                                     └─ show() gives none: cannot                       └─ refused: words gone, make new ones
 *                                                                                                            (the account read again first)
 *
 * The words are held only while they're shown: in the view for the card to draw, and the shown words' save step privately. Saving,
 * leaving (`dispose`) and a refusal drop them. Nothing here logs, and no line ever quotes a word.
 */
import { t } from "@lingui/core/macro";
import { setupLine } from "../../../core/auth/setup-words";
import type { KitKeeping } from "../../../core/recovery/kit-store";
import type { Recovery, ShownWords } from "../../../core/recovery/recovery";
import { claimSticker } from "../../../core/stickers/claims";

export const KIT_LINES = {
  /** Where this device can't make words (no crypto core, no backend, or no account key here). */
  get cannot() {
    return t`You can make your recovery words later, on another device that's already on your account: open Settings there, then Recovery words.`;
  },
  get unreachable() {
    return t`Can't check your account just now. Check your connection and try again.`;
  },
  /** show() failed outright: making words can be tried again. */
  get makeFailed() {
    return t`Couldn't make words on this device. Try again.`;
  },
  get network() {
    return t`Couldn't save them just now. Check your connection and try again.`;
  },
  get refused() {
    return t`These words weren't saved to your account, so they won't work. Cross out anything you wrote, then make new ones.`;
  },
  /**
   * The account has the words and the store didn't take them: they are still here, and the other ways to keep them are too. Said as it is, since the
   * Kit saved on this phone (if one was) still holds words from before.
   */
  get keepFailed() {
    return t`Your words are saved to your account, but not on this phone. Try again, save a copy, or write the words down.`;
  },
} as const;

/**
 * What "Save it for me" tells the person before the tap: where it goes, as what we know and never as done (the phone doesn't say whether
 * iCloud Keychain or Google's backup is on), and who could use it. Android offers it only where Google can encrypt the backup end to end.
 */
export const KEEP_LINES = {
  ios: {
    get where() {
      return t`Saved to your phone’s secure store. It syncs to your other Apple devices if iCloud Keychain is on.`;
    },
    get risk() {
      return t`Anyone who gets into your Apple account and knows one of your device passcodes could use this to open your Sylo.`;
    },
  },
  android: {
    get where() {
      return t`Saved to your Google account’s end-to-end encrypted backup, if backup is on.`;
    },
    get risk() {
      return t`Anyone who gets into your Google account and knows one of your device passcodes could use this to open your Sylo.`;
    },
  },
} as const;

/** "Save a copy": said before the share sheet opens, because the file goes to whatever the sheet offers. */
export const copyWarning = () => t`Anyone who gets this file can open your Sylo. Keep it somewhere private.`;

export type KitPhase = "checking" | "cannot" | "unreachable" | "kit" | "answered";

export interface KitView {
  readonly phase: KitPhase;
  /** cannot: why, truly. kit: what went wrong, if anything. */
  readonly line: string | null;
  /** The envelope has been peeled. */
  readonly opened: boolean;
  /** Words are being made (after the peel, or again after a refusal). */
  readonly making: boolean;
  /** The 24 words, while they're shown. */
  readonly words: readonly string[] | null;
  /** Any of them was visible at least once: "I've saved it" waits on it. */
  readonly seen: boolean;
  readonly saving: boolean;
  /** The last save was refused: these words don't work, new ones are needed. */
  readonly refused: boolean;
  /** "Save it for me" is offered, and where the Kit would go: the person's synced store, or this phone only. Null where there is no store. */
  readonly keeping: KitKeeping | null;
  /**
   * Which making of words the card draws: new words after a refusal or a failure are drawn on a fresh card (EmergencyKit keys KitCard by
   * it), so they come in fogged, with Show words off, and the card tells `seen()` again for them. The same card would never tell it twice.
   */
  readonly batch: number;
}

export const CHECKING: KitView = {
  phase: "checking",
  line: null,
  opened: false,
  making: false,
  words: null,
  seen: false,
  saving: false,
  refused: false,
  keeping: null,
  batch: 0,
};

export class KitFlow {
  #view: KitView;
  readonly #recovery: () => Recovery | undefined;
  readonly #onAnswered: () => void;
  readonly #listeners = new Set<() => void>();
  #shown: ShownWords | undefined;
  /** Each read, and each leaving: an answer from before the latest is dropped (a read overtaken, or the screen gone). */
  #gen = 0;
  #answered = false;
  #had = false;
  /** The account took the words on screen (their wrap is saved): a store that failed after it is retried alone, and "I've saved it" goes on at once. */
  #accountTook = false;

  constructor(recovery: () => Recovery | undefined, onAnswered: () => void, seed: Partial<KitView> = {}) {
    this.#recovery = recovery;
    this.#onAnswered = onAnswered;
    this.#view = { ...CHECKING, ...seed };
  }

  get view(): KitView {
    return this.#view;
  }

  getView = (): KitView => this.#view;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  #set(patch: Partial<KitView>) {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }

  /** The offer answered because the account already had its words (read at the start, before the peel, or before making them again). */
  get alreadyHad(): boolean {
    return this.#had;
  }

  /** The offer answered: once, and never after the screen left. `had`: it was the account's own words that answered it. */
  #answer(had = false) {
    if (this.#answered) return;
    this.#answered = true;
    this.#had = had;
    this.#shown = undefined;
    this.#set({ phase: "answered", words: null, saving: false, making: false });
    this.#onAnswered();
  }

  /**
   * Reads the device and the account, as src/core's screen does on mount: a phone that couldn't make its device says why, then the account's
   * words decide. Again whenever the session's Recovery changes, until the envelope has been opened (never from under words on screen).
   */
  async start(): Promise<void> {
    if (this.#answered || this.#view.opened) return;
    const gen = ++this.#gen;
    const recovery = this.#recovery();
    const current = () => gen === this.#gen && !this.#view.opened;
    if (recovery === undefined) {
      this.#set({ phase: "cannot", line: KIT_LINES.cannot });
      return;
    }
    this.#set({ phase: "checking", line: null });
    const problem = await (recovery.deviceProblem?.() ?? Promise.resolve(undefined)).catch(() => undefined);
    if (!current()) return;
    if (problem !== undefined) {
      this.#set({ phase: "cannot", line: setupLine(problem) });
      return;
    }
    const status = await recovery.status().catch(() => ({ kind: "unknown" }) as const);
    if (!current()) return;
    if (status.kind === "made") {
      // the account has its words (made on another device, or before a reinstall or a sign-out): nothing to show, the walk goes on
      this.#answer(true);
      return;
    }
    if (status.kind === "none") {
      const available = (await recovery.kit?.availability().catch(() => "none" as const)) ?? "none";
      if (!current()) return;
      // only a store that backs the Kit up end to end is offered: a phone that can keep it only on itself would lose it with the phone
      this.#set({ phase: "kit", line: null, keeping: available === "synced" ? available : null });
      return;
    }
    // unknown: never make words over ones the account may have; reading again is the way on
    this.#set({ phase: "unreachable", line: KIT_LINES.unreachable });
  }

  /**
   * The envelope came off: the account is read once more, then the words are made, never before. The read at the start can be old (words saved
   * on another device since, while this one sat sealed), and new words saved over those would replace them.
   */
  async peel(): Promise<void> {
    if (this.#view.phase !== "kit" || this.#view.opened) return;
    const recovery = this.#recovery();
    const gen = this.#gen;
    this.#set({ opened: true, making: true, line: null });
    const status = recovery === undefined ? ({ kind: "none" } as const) : await recovery.status().catch(() => ({ kind: "unknown" }) as const);
    if (gen !== this.#gen) return;
    if (status.kind === "made") {
      this.#answer(true);
      return;
    }
    if (status.kind === "unknown") {
      // sealed again: reading again is the way on, and nothing is made over words the account may have
      this.#set({ phase: "unreachable", opened: false, making: false, line: KIT_LINES.unreachable });
      return;
    }
    this.#set({ making: false });
    await this.#make();
  }

  async #make(again = false): Promise<void> {
    const recovery = this.#recovery();
    if (this.#view.making || this.#view.saving || recovery === undefined) return;
    const gen = this.#gen;
    this.#accountTook = false;
    this.#set({ making: true, line: null, refused: false, words: null, seen: false, ...(again ? { batch: this.#view.batch + 1 } : null) });
    let shown: ShownWords | undefined;
    try {
      shown = await recovery.show();
    } catch {
      if (gen === this.#gen) this.#set({ making: false, line: KIT_LINES.makeFailed });
      return;
    }
    // the screen left while they were made: they go unseen
    if (gen !== this.#gen) return;
    if (shown === undefined) {
      // this device holds no key to make words with: say so, and go on
      this.#set({ phase: "cannot", making: false, line: KIT_LINES.cannot });
      return;
    }
    this.#shown = shown;
    this.#set({ making: false, words: shown.words });
  }

  /**
   * Making words again: after making failed, or after a refusal (the refused words never work, so they're gone). The account is read again
   * first, as it was before the peel: new words that were saved would replace any it has gained since (made on another device on it, or a
   * refused save that landed after all), and those are never replaced silently. Words there: the offer is answered, as at the start.
   * Couldn't say: nothing is made, the line says so, and the way on stays as it was.
   */
  async makeAgain(): Promise<void> {
    const v = this.#view;
    const recovery = this.#recovery();
    if (v.phase !== "kit" || !v.opened || v.making || v.saving || (v.words !== null && !v.refused) || recovery === undefined) return;
    const gen = this.#gen;
    this.#set({ making: true, line: null });
    const status = await recovery.status().catch(() => ({ kind: "unknown" }) as const);
    if (gen !== this.#gen) return;
    if (status.kind === "made") {
      this.#answer(true);
      return;
    }
    if (status.kind === "unknown") {
      this.#set({ making: false, line: KIT_LINES.unreachable });
      return;
    }
    this.#set({ making: false });
    await this.#make(true);
  }

  /** Any word was visible: the person has looked. */
  seen() {
    if (this.#view.words !== null && !this.#view.seen) this.#set({ seen: true });
  }

  /** "I've saved it": the wrap goes to the account, and only then is the offer answered. Not before the words were looked at. */
  async save(): Promise<void> {
    const shown = this.#shown;
    const v = this.#view;
    if (shown === undefined || v.words === null || !v.seen || v.saving || v.phase !== "kit") return;
    await this.#record(shown);
  }

  /**
   * "Save it for me": the words go to the account as "I've saved it" does, then to the phone's credential store, and the offer is answered once
   * both have them. The account not taking them is as for "I've saved it" (nothing is written to the store); the store not taking them leaves
   * the words here with a line, the account having them. Not before they exist and have been looked at once (the screen offers it then).
   */
  async keepForMe(): Promise<void> {
    const shown = this.#shown;
    const v = this.#view;
    if (shown?.keep === undefined || v.words === null || !v.seen || v.saving || v.phase !== "kit" || v.keeping === null) return;
    const gen = this.#gen;
    // busy at once, also on a retry that only writes the store (the account already has the words): no second tap while it works
    this.#set({ saving: true, line: null });
    const to = await this.#toAccount(shown);
    if (!to.took) {
      if (to.current) this.#failed(to.problem);
      return;
    }
    // the account has them, so the store may: even when the screen has left meanwhile (the person asked for it, and an old Kit shouldn't stay)
    const kept = await shown.keep().catch(() => ({ ok: false }) as const);
    if (gen !== this.#gen) return;
    if (!kept.ok) {
      this.#set({ saving: false, line: KIT_LINES.keepFailed });
      return;
    }
    this.#answer();
  }

  async #record(shown: ShownWords): Promise<void> {
    const to = await this.#toAccount(shown);
    if (!to.current) return;
    if (to.took) {
      this.#answer();
      return;
    }
    this.#failed(to.problem);
  }

  /**
   * The wrap goes to the account, once: words it already took are not sent again. Saved on this device is the one thing that earns
   * "hello-kept-words", claimed until your Sylo answers (core/stickers/claims). `current`: the screen hasn't left meanwhile (when it has, nothing
   * moves from here; saved, the account has them, so the next visit goes on at once).
   */
  async #toAccount(
    shown: ShownWords,
  ): Promise<
    { readonly took: true; readonly current: boolean } | { readonly took: false; readonly current: boolean; readonly problem: "network" | "refused" }
  > {
    if (this.#accountTook) return { took: true, current: true };
    const gen = this.#gen;
    this.#set({ saving: true, line: null });
    const saved = await shown.save().catch(() => ({ ok: false, problem: "refused" }) as const);
    if (saved.ok) claimSticker("hello-kept-words");
    const current = gen === this.#gen;
    if (!saved.ok) return { took: false, current, problem: saved.problem };
    if (current) this.#accountTook = true;
    return { took: true, current };
  }

  #failed(problem: "network" | "refused") {
    if (problem === "network") {
      this.#set({ saving: false, line: KIT_LINES.network });
      return;
    }
    // refused: the account didn't take them, so they don't work; they go, and new ones are made
    this.#shown = undefined;
    this.#set({ saving: false, words: null, seen: false, refused: true, line: KIT_LINES.refused });
  }

  /**
   * Continue where words can't be made here (or, after a refusal, without them for now): the offer is answered as src/core's screen
   * answers "Not now". Only in those two places.
   */
  goOn() {
    if (this.#view.phase === "cannot" || (this.#view.phase === "kit" && this.#view.refused && this.#view.words === null && !this.#view.making)) {
      this.#answer();
    }
  }

  /**
   * Not now, where the offer has one: the computer path's offer before the egg (screens/(onboarding)/computer-words.tsx), never the first
   * device's Kit. The words go, unsaved; anything still on its way is dropped, and a save that lands after it is the account's.
   */
  notNow() {
    if (this.#view.phase === "answered" || this.#view.saving) return;
    this.#gen += 1;
    this.#answer();
  }

  /** Try again where the account couldn't be read. */
  retry(): Promise<void> {
    return this.#view.phase === "unreachable" ? this.start() : Promise.resolve();
  }

  /**
   * The screen left: the words go with it, and anything still on its way is dropped (a save that lands after it is the account's: the next
   * visit finds the words made and goes on). Coming back starts over, sealed.
   */
  leave() {
    this.#gen += 1;
    this.#shown = undefined;
    this.#accountTook = false;
    if (!this.#answered) this.#set({ ...CHECKING });
  }
}

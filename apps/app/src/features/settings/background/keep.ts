/**
 * A person's backgrounds kept on this device, joined to the app: the keeper (design/backdrop/keeper.ts: the last four, sealed) opens when the app's
 * cache does, under the same seal, and is wiped with it (signing out, another account, a device that keeps nothing).
 *
 *   bindBackgrounds();                       // once, as the app opens (app/_layout.tsx)
 *   const photo = await keepChosen(made);    // a picture just chosen: sealed and kept, and the picture to draw
 *   switchBackground(id) · forgetBackground(id)
 *   setDarkBackground(id)                    // a kept picture as the one shown while the device is in its dark mode (null: the same in both)
 *   const { items, current } = useKeptBackgrounds();
 *   const editing = await beginEdit();       // the picture on show, opened for the editor (./BackgroundEditor.tsx); finishEdit(...) keeps what was made
 *
 * As the app opens, the keys are not there yet. So that the app does not open plain and then change, what is known of the picture in use without
 * opening it (its own colour, its treatment, the colours of its bands: `Hint`, colours and numbers only) is kept beside the theme's choice, and
 * stands in for the picture, as one flat colour under the picture's own veil, until the keys come and the picture is read.
 */

import { LOOK_PICTURE_MAX_BYTES } from "@sylo/protocol/client/look-recipe";
import { Appearance, Platform } from "react-native";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { MOCK } from "@/api/config";
import { onCacheSealer, onCacheWipe } from "@/core/cache/cache";
import { useThemePreference } from "@/design";
import { base64Of, pictureType } from "@/design/backdrop/base64";
import { type Edited, recordAfter, type Wants } from "@/design/backdrop/edit";
import { type Imported, measuredOf, shownCopy, within } from "@/design/backdrop/import";
import { Keeper, type PictureSeal } from "@/design/backdrop/keeper";
import { type Hint, hintOf, type Kept, type KeptAs, type KeptList, NOTHING_KEPT, readHint } from "@/design/backdrop/kept";
import type { Pixels } from "@/design/backdrop/measure";
import { MATTE } from "@/design/backdrop/plan";
import { pngDataUri } from "@/design/backdrop/png";
import { LOOK_LONG } from "@/design/backdrop/recipe";
import { type BackdropPhoto, useBackdrop } from "@/design/backdrop-store";
import { parseColor } from "@/design/color";
import { zustandStorage } from "@/state/storage";

import { forgetPicture, openKept, readPicture, showPicture, sweepPictures } from "./open-picture";
import { clearShelf, openShelf } from "./shelf";

/** What stands in for the picture in use until it is read. Colours and numbers: nothing here is the picture. */
const useHint = create<{ hint: Hint | null; night: Hint | null }>()(
  persist(() => ({ hint: null as Hint | null, night: null as Hint | null }), {
    name: "sylo.backdrop",
    storage: zustandStorage,
    version: 1,
    // read by the rules, never trusted as it lies. `night`: the same for the picture for dark, where there is one
    merge: (kept, now) => ({
      ...now,
      hint: readHint((kept as { hint?: unknown } | undefined)?.hint),
      night: readHint((kept as { night?: unknown } | undefined)?.night),
    }),
  }),
);

/**
 * Whether the picture for dark is the one to show now: the app follows the device (Mode: Auto) and the device is in its dark mode. With Light or
 * Dark chosen in the app there is nothing to alternate between, and the picture in use is shown. (As design/theme.tsx reads the device: anything
 * but light is dark.)
 */
function deviceDark(): boolean {
  if (useThemePreference.getState().mode !== "system") return false;
  try {
    return Appearance.getColorScheme() !== "light";
  } catch {
    return false;
  }
}

/** The record that is drawn: the picture for dark while `deviceDark` and there is one, else the one in use. None with none in use. */
function onShowOf(list: KeptList): Kept | undefined {
  if (list.current === null) return undefined;
  const night = typeof list.dark === "string" && deviceDark() ? list.items.find((it) => it.id === list.dark) : undefined;
  return night ?? list.items.find((it) => it.id === list.current);
}

/** The backgrounds kept, for a page that lists them. */
export const useKeptBackgrounds = create<KeptList>()(() => NOTHING_KEPT);

let keeper: Keeper | undefined;
/** Moves at every wipe: work that began before it does not finish after it. */
let generation = 0;
let bound = false;
/** The picture on show is the stand-in, not a picture. */
let standing = false;
/** What the open shelf keeps is still there at the next launch (a browser with no storage of its own keeps to the page's memory). */
let lasting = false;
/** Tells this app's other tabs that what is kept changed here (a browser's shelf: ./shelf.ts); and stops hearing them. */
let tellTabs: (() => void) | undefined;
let stopTabs: (() => void) | undefined;

function standIn(hint: Hint): BackdropPhoto {
  const pixel = pngDataUri({ width: 1, height: 1, data: [...parseColor(hint.ground).rgb, 255] });
  return { ...hint, uri: pixel, original: pixel, surround: pixel, focal: { x: 0.5, y: 0.5 }, standIn: true };
}

/** Which kept file is on show: its record and the copy of it (a re-made shown copy is a new `rev`). */
const fileKey = (record: Kept) => `${record.id}:${record.rev ?? 0}:${record.soft ? 1 : 0}`;
/** The kept file last opened to be drawn, and the address it was given: the same file is not opened again (a new address would flash the background). */
let onShowFile: { key: string; uri: string } | null = null;

/** A kept record as it is drawn, from the address it is already drawn at. */
function redrawn(record: Kept, at: BackdropPhoto): BackdropPhoto {
  const { at: _at, soft: _soft, rev: _rev, ...rest } = record;
  return { ...rest, uri: at.uri, original: at.original };
}

function drawn(record: Kept, bytes: Uint8Array): BackdropPhoto {
  const { at: _at, soft: _soft, rev: _rev, ...rest } = record;
  const uri = showPicture(bytes);
  onShowFile = { key: fileKey(record), uri };
  // the tidy original is asked of the keeper when an editor wants it (`originalOf`): at launch only what is shown is opened
  return { ...rest, uri, original: uri };
}

/** Puts a picture (or none) on show and lets go of the one that was. A developer's test picture is left where it is. */
function show(photo: BackdropPhoto | null): void {
  const was = useBackdrop.getState();
  if (was.dev) return;
  standing = false;
  useBackdrop.getState().set(photo);
  if (was.photo !== null) {
    // what the new picture still draws from stays (an edit keeps the original, and the shown copy too where only its veil changed)
    for (const old of new Set([was.photo.uri, was.photo.original])) if (old !== photo?.uri && old !== photo?.original) forgetPicture(old);
  }
}

function mirror(): void {
  useKeptBackgrounds.setState(keeper?.list ?? NOTHING_KEPT, true);
}

function noteStandIn(record: Hint | null): void {
  // only where what is kept is still there at the next launch: a stand-in for a picture that is gone would be a wrong colour and nothing after it
  if (record === null || !lasting) {
    useHint.setState({ hint: null, night: null });
    return;
  }
  // both of them, as the list has them: the next launch may be by day or by night
  const list = keeper?.list;
  const day = list?.items.find((it) => it.id === list.current);
  const night = typeof list?.dark === "string" ? list.items.find((it) => it.id === list.dark) : undefined;
  useHint.setState({ hint: hintOf(day ?? record), night: night === undefined ? null : hintOf(night) });
}

/** The picture is gone (never kept, its file lost, wiped): the choice goes back to no background, so the page that lists them shows what is true. */
function noPicture(): void {
  noteStandIn(null);
  if (standing || useBackdrop.getState().photo?.id !== undefined) show(null);
  if (useThemePreference.getState().background === "photo" && useBackdrop.getState().photo === null) useThemePreference.getState().setBackground("none");
}

/**
 * As the keys come: the picture in use is read and takes the stand-in's place. `first`: the shelf has just opened, and a picture chosen in this
 * run before it did (not kept: there were no keys then) stays on show rather than the one kept before it.
 */
function restore(first = false): void {
  if (keeper === undefined) return;
  const now = useBackdrop.getState().photo;
  if (first && !standing && now !== null && now.id === undefined && !useBackdrop.getState().dev) {
    mirror();
    return;
  }
  let record = onShowOf(keeper.list);
  // with another background chosen, the picture stays sealed until it is chosen again (`choosePicture`)
  if (record !== undefined && !standing && useThemePreference.getState().background !== "photo") {
    mirror();
    return;
  }
  let bytes = record === undefined ? undefined : keeper.shown(record.id);
  if (record !== undefined && bytes === undefined) {
    // its file is gone (its record went with it): where that was the picture for dark, the one in use is shown
    record = onShowOf(keeper.list);
    bytes = record === undefined ? undefined : keeper.shown(record.id);
  }
  mirror();
  if (record === undefined || bytes === undefined) {
    // a picture chosen in this run and not kept (no keys were there then) stays on show
    if (standing || useBackdrop.getState().photo === null) noPicture();
    return;
  }
  // the same file already on show (another tab changed the list; a tile tapped while the picture for dark is the one drawn): its record may have
  // changed (a veil set elsewhere), its address stays, so the picture does not blank and decode again
  const was = useBackdrop.getState().photo;
  if (!standing && was !== null && was.id === record.id && onShowFile?.key === fileKey(record) && onShowFile.uri === was.uri) {
    show(redrawn(record, was));
    noteStandIn(record);
    return;
  }
  show(drawn(record, bytes));
  noteStandIn(record);
}

/**
 * Not a seal: a development build on sample data has no keys and no cache (session/SessionBridge.tsx is not mounted there), so nothing would ever
 * be kept and none of this could be run on a simulator. This stands in for the seal there and nowhere else; the pictures are a developer's.
 */
const devSeal: PictureSeal = {
  seal: (_slot, plain) => plain.map((b) => b ^ 0xa5),
  open: (_slot, envelope) => envelope.map((b) => b ^ 0xa5),
};

function asksRealShelf(): boolean {
  return typeof location !== "undefined" && typeof location.search === "string" && new URLSearchParams(location.search).get("backdrop-keep") === "1";
}

export function bindBackgrounds(): void {
  if (bound) return;
  bound = true;
  sweepPictures();
  const stands = useHint.getState();
  const hint = stands.night !== null && deviceDark() ? stands.night : stands.hint;
  if (hint !== null && useThemePreference.getState().background === "photo" && useBackdrop.getState().photo === null) {
    useBackdrop.getState().set(standIn(hint));
    standing = true;
  }
  let opens = 0;
  const open = (seal: PictureSeal) => {
    const mine = generation;
    const turn = ++opens;
    void openShelf(seal).then((opened) => {
      // wiped while the shelf was read: it is the next account's to open. And only the latest seal's shelf is taken up
      if (mine !== generation || turn !== opens) return;
      try {
        keeper = new Keeper(opened.shelf, seal);
        lasting = opened.lasting;
      } catch {
        keeper = undefined;
      }
      stopTabs?.();
      tellTabs = opened.changed;
      // another tab changed what is kept: the shelf has been read again, so the list is read again from it, and what is on show follows it
      stopTabs = opened.elsewhere?.(() => {
        if (mine !== generation || turn !== opens) return;
        try {
          keeper = new Keeper(opened.shelf, seal);
        } catch {
          keeper = undefined;
        }
        restore();
      });
      restore(true);
    });
  };
  onCacheSealer(open);
  onCacheWipe(() => {
    generation += 1;
    try {
      keeper?.clear();
    } catch {
      // nothing to clear
    }
    // and what an earlier account kept, where this run never opened it
    clearShelf();
    keeper = undefined;
    lasting = false;
    stopTabs?.();
    stopTabs = undefined;
    tellTabs = undefined;
    mirror();
    // whatever picture is on show, kept or not, is the last account's
    show(null);
    noPicture();
  });
  // a day picture and a night picture: what is on show follows the app's mode and the device's own
  // and as a picture becomes the background again: leaving Sky for Auto keeps the mode as it was (Sky follows the device too), and the picture,
  // left sealed while the sky was on, is read now
  useThemePreference.subscribe((now, was) => {
    // Light or Dark left for Auto on a phone: the picture follows once the phone says its own mode again. Until ThemeProvider lets the forced mode go
    // (after it draws, and the phone's main thread after that: design/appearance.ts `nativeScheme`), Appearance answers the forced one, and on a light
    // phone `deviceDark` read Dark: the picture for dark showed for a beat. The phone's word comes through the listener below; this is in case it
    // says nothing (its own mode is the one that was forced).
    if (Platform.OS !== "web" && now.mode === "system" && was.mode !== "system" && now.background === was.background) {
      clearTimeout(autoLater);
      autoLater = setTimeout(follow, AUTO_SETTLES_MS);
      return;
    }
    if (now.mode !== was.mode || (now.background === "photo" && was.background !== "photo")) follow();
  });
  try {
    Appearance.addChangeListener(() => follow());
  } catch {
    // no word from the device: the picture changes at the next launch
  }
  // (not where a developer asked a browser for the real shelf, `?backdrop-keep=1`: dev/backdrop-fixture.ts opens the cache itself there)
  if (__DEV__ && MOCK && !asksRealShelf()) open(devSeal);
}

type Made = Extract<Imported, { ok: true }>;

/** Where the keeper stands now, for a picture about to be chosen: handed back to `keepChosen`, which keeps nothing made across a sign-out. */
export function choosingSince(): number {
  return generation;
}

/**
 * Keeps a picture just made (design/backdrop/import.ts) and puts it on show as the background. Where it cannot be kept (no keys in this run, no
 * room), it is shown all the same from the files it was made in, and lasts until the app closes.
 */
export async function keepChosen(made: Made, as: KeptAs = "current", since: number = generation): Promise<"shown" | "kept" | null> {
  const mine = generation;
  if (since !== mine) {
    // signed out while it was being made (`since`: when the person chose it, `choosingSince`): the last account's, never shown to the next
    forgetPicture(made.photo.uri);
    forgetPicture(made.original);
    return null;
  }
  const photo = made.photo;
  if (keeper !== undefined) {
    try {
      const soft = made.photo.uri !== made.original;
      const original = await readPicture(made.original);
      const shown = soft ? await readPicture(made.photo.uri) : undefined;
      // signed out while it was read: it is nobody's to keep or to show
      if (mine !== generation) {
        forgetPicture(made.photo.uri);
        forgetPicture(made.original);
        return null;
      }
      const { uri: _uri, original: _original, id: _id, ...record } = made.photo;
      // the keeper as it is NOW: another tab may have changed what is kept while the picture was read, and the list is read again then
      const kept = keeper?.add(record, shown === undefined ? { original } : { original, shown }, Date.now(), as) ?? null;
      if (kept !== null) {
        tellTabs?.();
        // the files it was made in are the picture in the clear: they go now that it is sealed
        forgetPicture(made.photo.uri);
        forgetPicture(made.original);
        mirror();
        useThemePreference.getState().setBackground("photo");
        // What is drawn follows the list and the device's mode: the picture just kept, unless the other of the two is the one for now (a picture
        // for dark added by day; a picture added at night while there is one for dark). It is kept and chosen all the same, and shows in its turn.
        const onShow = onShowOf(keeper?.list ?? NOTHING_KEPT);
        if (onShow !== undefined && onShow.id !== kept.id) {
          follow();
          noteStandIn(onShow);
          return "kept";
        }
        show(drawn(kept, shown ?? original));
        noteStandIn(kept);
        return "shown";
      }
    } catch {
      // shown from its own files, for this run
    }
  }
  if (mine !== generation) {
    // signed out while it was made: it is the last account's, never shown to the next
    forgetPicture(made.photo.uri);
    forgetPicture(made.original);
    return null;
  }
  if (as === "dark") {
    // a picture for dark is one of the kept ones or it is nothing: what could not be kept is let go, and nothing has changed
    forgetPicture(made.photo.uri);
    forgetPicture(made.original);
    return null;
  }
  mirror();
  show(photo);
  useThemePreference.getState().setBackground("photo");
  return "shown";
}

/** Makes a kept background the one in use. False when it is not there any more (its record is then gone too). */
export function switchBackground(id: string): boolean {
  if (keeper === undefined) return false;
  const record = keeper.list.items.find((it) => it.id === id);
  const bytes = record === undefined ? undefined : keeper.shown(id);
  if (record === undefined || bytes === undefined) {
    mirror();
    return false;
  }
  keeper.choose(id);
  tellTabs?.();
  useThemePreference.getState().setBackground("photo");
  // what is drawn follows the list: the picture just chosen, or the one for dark while the device is dark
  restore();
  return true;
}

/**
 * Makes a kept background the one shown while the device is in its dark mode (null: none, the picture in use is shown in both). False when it is
 * not kept or could not be written.
 */
export function setDarkBackground(id: string | null): boolean {
  if (keeper === undefined || !keeper.setDark(id)) return false;
  tellTabs?.();
  follow();
  mirror();
  noteStandIn(onShowOf(keeper.list) ?? null);
  return true;
}

/** Puts on show what the list and the device's mode now say, where that is not what is on show already. */
function follow(): void {
  if (keeper === undefined || useThemePreference.getState().background !== "photo") return;
  // a picture on show that is not kept (it could not be: no room, no keys yet) is the person's latest choice: the kept one never takes its place
  const now = useBackdrop.getState();
  if (!standing && !now.dev && now.photo !== null && now.photo.id === undefined) return;
  const record = onShowOf(keeper.list);
  if (record === undefined) return;
  if (!standing && useBackdrop.getState().photo?.id === record.id) return;
  restore();
}

/** Forgets a kept background. If it was the one on show, there is no picture on show. */
export function forgetBackground(id: string): void {
  if (keeper === undefined) return;
  keeper.remove(id);
  tellTabs?.();
  mirror();
  if (keeper.list.current === null) {
    // the picture in use went (and the one for dark with it): no picture
    if (useBackdrop.getState().photo?.id !== undefined) noPicture();
    return;
  }
  // the one for dark went while it was on show: the one in use takes its place
  follow();
  noteStandIn(onShowOf(keeper.list) ?? null);
}

/** Lets go of the picture on show where it is not a kept one (it could not be kept, and lasts only until the app closes): no background. */
export function forgetShown(): void {
  const { photo, dev } = useBackdrop.getState();
  if (photo === null || dev || photo.id !== undefined || photo.standIn) return;
  show(null);
  noPicture();
}

/** The long sides tried for the copy Sylo looks at, largest first: the first whose file fits the wire is sent. */
const LOOK_SIZES = [LOOK_LONG, 384, 288, 216, 160] as const;
/** How long a phone takes to say its own mode again once a forced Light or Dark is let go (Auto chosen): the picture follows after it at the latest. */
const AUTO_SETTLES_MS = 350;
let autoLater: ReturnType<typeof setTimeout> | undefined;

/** How long an editor's replaced copy outlives its replacement on a phone: the new one is read well within it. */
const SWAP_MS = 2000;

/** The copy of a picture that is shown, as the editor made it: where it is, and whether it is the picture as it was kept (no softening, no dots). */
export type Baked = { uri: string; plain: boolean };

/** A picture opened for the editor: what the editor's model and its preview need, and nothing that touches the screen. */
export type Editing = {
  /** The picture as it was when the editor opened. */
  photo: BackdropPhoto;
  /** Its small measured copy: what its floors are planned on (design/backdrop/edit.ts). */
  small: Pixels;
  /** The middling copy the small one is averaged from: what a zoomed picture's floors are also planned on. */
  mid: Pixels;
  /**
   * The copy that is shown, made again for a softening and a dithering: for the preview, and then for keeping. One at a time: the copy made before
   * it is let go.
   */
  bake(blur: number, dither: number): Promise<Baked>;
  /**
   * A small copy of the picture for Sylo to look at ("Let Sylo enhance this"): `LOOK_LONG` on its long side, re-encoded, as a data address held in
   * memory. The file it is made in is deleted before this returns.
   */
  look(): Promise<string>;
  /** Lets go of the opened picture and of every copy made here that is not on show. */
  close(): void;
};

/**
 * Opens a picture for the editor: the kept picture `id` where one is asked for (the row an Edit sits under: the one in use, or the one for dark, on
 * show or not), else the picture on show. Null when there is none of the person's own, or it cannot be read.
 */
export async function beginEdit(id?: string): Promise<Editing | null> {
  const { photo: onShow, dev } = useBackdrop.getState();
  if (dev || standing) return null;
  // a kept picture that is not the one on show: drawn here from what is kept, for this editor alone (its address is let go as the editor closes)
  let photo = onShow;
  let offShow: string | undefined;
  if (id !== undefined && onShow?.id !== id) {
    const record = keeper?.list.items.find((it) => it.id === id);
    const bytes = record === undefined ? undefined : keeper?.shown(id);
    if (record === undefined || bytes === undefined) return null;
    const { at: _at, soft: _soft, rev: _rev, ...rest } = record;
    offShow = showPicture(bytes);
    photo = { ...rest, uri: offShow, original: offShow };
  }
  if (photo === null) return null;
  const mine = generation;
  try {
    const kept = photo.id === undefined ? undefined : keeper?.original(photo.id);
    const bytes = kept ?? (await readPicture(photo.original));
    const opened = await openKept(bytes, MATTE.dark);
    if (opened === null || mine !== generation) {
      opened?.close();
      if (offShow !== undefined) forgetPicture(offShow);
      return null;
    }
    const stored = { width: opened.width, height: opened.height };
    let measured: Awaited<ReturnType<typeof measuredOf>>;
    try {
      measured = await measuredOf(opened, stored);
    } catch (e) {
      // what opening it took is let go on this path too
      opened.close();
      throw e;
    }
    const { small, mid } = measured;
    // the tidy original as an address, for a treatment that leaves the picture as it was kept: made when first needed. A kept picture's is made
    // here from its bytes (it is never a file); one that is not kept has its own
    let plain: string | undefined;
    let last: string | undefined;
    let closed = false;
    // each ask of `bake`, in order: a copy that finishes after a later ask was made is let go, never the later one
    let asks = 0;
    const letGo = (uri: string | undefined) => {
      const onShow = useBackdrop.getState().photo;
      if (uri !== undefined && uri !== onShow?.uri && uri !== onShow?.original) forgetPicture(uri);
    };
    // the copy a newer one replaces stays a moment: the preview keeps drawing it under the new one until that one is read (./EditorPreview.tsx), and
    // a phone deletes the file at once (the web's own release already waits: ./open-picture.ts)
    const letGoAfterSwap = (uri: string | undefined) => {
      if (uri === undefined) return;
      if (Platform.OS === "web") letGo(uri);
      else setTimeout(() => letGo(uri), SWAP_MS);
    };
    return {
      photo,
      small,
      mid,
      async bake(blur, dither) {
        const ask = ++asks;
        const made = await shownCopy(opened, stored, blur, dither);
        if (closed || ask !== asks) {
          if (made !== null) forgetPicture(made);
          throw new Error(closed ? "closed" : "stale");
        }
        letGoAfterSwap(last);
        last = made ?? undefined;
        if (made !== null) return { uri: made, plain: false };
        plain ??= kept !== undefined ? showPicture(bytes) : photo.original;
        return { uri: plain, plain: true };
      },
      async look() {
        // smaller until it fits what the wire carries (a detailed picture written nearly whole is large for its size)
        for (const long of LOOK_SIZES) {
          const made = await opened.encode(await opened.pixels(within(stored, long)));
          try {
            const copy = await readPicture(made);
            if (copy.length <= LOOK_PICTURE_MAX_BYTES || long === LOOK_SIZES.at(-1)) return `data:${pictureType(copy)};base64,${base64Of(copy)}`;
          } finally {
            forgetPicture(made);
          }
        }
        throw new Error("no copy");
      },
      close() {
        closed = true;
        opened.close();
        letGo(last);
        if (kept !== undefined) letGo(plain);
        letGo(offShow);
      },
    };
  } catch {
    if (offShow !== undefined) forgetPicture(offShow);
    return null;
  }
}

/**
 * Keeps what the editor made (its Done) and puts it on show. `baked`: the shown copy made again (`Editing.bake`), where the softening or the
 * dithering changed; undefined: the file that is shown stays, and only its record changes. False when nothing was done (signed out meanwhile, or
 * another picture is on show by now).
 */
export async function finishEdit(editing: Editing, wants: Wants, got: Edited, baked: Baked | undefined): Promise<boolean> {
  const mine = generation;
  const before = editing.photo;
  const onShow = useBackdrop.getState().photo;
  const showing = onShow !== null && onShow.uri === before.uri;
  // a kept picture that is not on show (the one for dark by day, or the day's one by night): its edit is kept for it, and what is on show stays
  if (!showing) return before.id !== undefined && keepOffShow(before.id, wants, got, baked, mine);
  // as it was made: what is shown where the picture is not kept, or could not be
  let next = recordAfter(before, got, wants, { uri: baked?.uri ?? before.uri });
  if (keeper !== undefined && before.id !== undefined) {
    try {
      const bytes = baked === undefined || baked.plain ? undefined : await readPicture(baked.uri);
      if (mine !== generation) return false;
      // the keeper as it is now (another tab may have changed what is kept while the copy was read)
      const holder = keeper;
      if (holder === undefined) return false;
      const { uri: _uri, original: _original, id: _id, ...record } = next;
      const kept = holder.update(before.id, record, baked === undefined ? undefined : (bytes ?? null));
      if (kept !== null) {
        tellTabs?.();
        // a copy made again is drawn from memory, as every kept picture is (the file it was made in is let go when the editor closes)
        const shown = baked === undefined ? undefined : (bytes ?? holder.original(before.id));
        if (shown !== undefined) next = drawn(kept, shown);
        noteStandIn(kept);
      }
    } catch {
      // shown for this run as it was made
    }
  }
  if (mine !== generation) return false;
  mirror();
  show(next);
  return true;
}

/** `finishEdit` for a kept picture that is not the one on show: its record (and its shown copy, made again) change where it is kept, and nothing is shown. */
async function keepOffShow(id: string, wants: Wants, got: Edited, baked: Baked | undefined, mine: number): Promise<boolean> {
  const holder = keeper;
  const record = holder?.list.items.find((it) => it.id === id);
  if (holder === undefined || record === undefined) return false;
  try {
    const bytes = baked === undefined || baked.plain ? undefined : await readPicture(baked.uri);
    if (mine !== generation || keeper !== holder) return false;
    const { at: _at, soft: _soft, rev: _rev, ...was } = record;
    const next = recordAfter({ ...was, uri: "", original: "" }, got, wants, { uri: "" });
    const { uri: _uri, original: _original, id: _id, ...fields } = next;
    if (holder.update(id, fields, baked === undefined ? undefined : (bytes ?? null)) === null) return false;
    tellTabs?.();
    mirror();
    // the colour that stands in for the picture at the next launch, as the edit leaves it (the picture for dark's, where it is the one shown then)
    noteStandIn(onShowOf(holder.list) ?? null);
    // the same picture came on show meanwhile (the device turned dark while its picture for dark was edited): it is drawn again, as edited
    const now = useBackdrop.getState().photo;
    const kept = holder.list.items.find((it) => it.id === id);
    const shown = kept === undefined || now?.id !== id ? undefined : holder.shown(id);
    if (kept !== undefined && shown !== undefined) show(drawn(kept, shown));
    return true;
  } catch {
    return false;
  }
}

/** A kept background's tidy original as an address to draw from, for an editor; undefined when it is gone. The caller lets it go (`forgetPicture`). */
export function originalOf(id: string): string | undefined {
  const bytes = keeper?.original(id);
  return bytes === undefined ? undefined : showPicture(bytes);
}

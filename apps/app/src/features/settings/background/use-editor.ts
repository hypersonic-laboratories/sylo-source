/**
 * The editor's working state: the picture opened (./keep.ts `beginEdit`), what the person asks of it as they move the sliders, and what they get
 * for it (design/backdrop/edit.ts), which is never under the picture's floors.
 *
 *   const editor = useBackgroundEditor();   // editor.phase: "opening" | "failed" | "ready"
 *
 * - The sliders' values are shared values: the preview's veil and grain follow them on the UI thread. React hears of a slider only as it crosses a
 *   step or is let go, and then the floors are worked out again (a tint, grain, dithering or softening moves them) a moment after the last step.
 * - A veil or a softening the person has not touched follows its floor as the floor moves; one they have set stays where they put it, or at the
 *   floor if that has risen past it.
 * - The softening and the dithering are baked into the copy that is shown: that copy is made again, off the drag, once the values rest, and the
 *   preview shows it. Done keeps the last one made; closing without Done lets every copy go.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { type SharedValue, useSharedValue } from "react-native-reanimated";

import { useTheme } from "@/design";
import { type Look, MAX_GRAIN, MAX_TINT } from "@/design/backdrop/derive";
import { type Edited, edited, needsBake, pointOf, type Wants, wantsOf } from "@/design/backdrop/edit";
import { type Asked, askForRecipe } from "@/design/backdrop/enhance";
import { type Focal, zoomOf } from "@/design/backdrop/fit";
import { measure } from "@/design/backdrop/measure";
import { briefOf, type Recipe } from "@/design/backdrop/recipe";
import { type BackdropPhoto, useBackdrop } from "@/design/backdrop-store";
import { parseColor } from "@/design/color";

import { askSylo } from "./ask-sylo";
import { type Baked, beginEdit, type Editing, finishEdit } from "./keep";

/** How long after the last step the floors are worked out again, and the shown copy made again. */
const SETTLE_MS = 140;
/** How often, and how many times, the picture is asked for again when the editor opened before it was read. */
const WAIT_MS = 700;
const WAIT_TRIES = 6;
/** A tint as it is first laid: enough to see, well under the most. */
const FIRST_TINT = 0.18;

export type EditorValues = {
  blur: SharedValue<number>;
  dark: SharedValue<number>;
  light: SharedValue<number>;
  tintStrength: SharedValue<number>;
  tintR: SharedValue<number>;
  tintG: SharedValue<number>;
  tintB: SharedValue<number>;
  /** The tint as the veil is to draw it now: the strength where a colour is chosen, else none. */
  tintShown: SharedValue<number>;
  grain: SharedValue<number>;
  dither: SharedValue<number>;
  /** How far in the person zoomed: 1 (not at all) to `MOST_ZOOM` (design/backdrop/fit.ts). */
  zoom: SharedValue<number>;
};

export type { Recipe };

/**
 * Where "Let Sylo enhance this" stands. `failed.again`: whether one more try is offered (once, after a timeout or an answer that was no recipe; not
 * where there is no Sylo to ask). `done.note`: Sylo's few words on what it did, where it sent any.
 */
export type Enhancing =
  | { state: "idle" }
  | { state: "working" }
  | { state: "failed"; why: "timeout" | "unavailable" | "sparks" | "invalid"; again: boolean }
  | { state: "done"; note?: string };

/** The sliders by name ("specks" is Grain's: the plain word is also an icon's name, which the web's icon font check reads from any string). */
export type Slider = "blur" | "dark" | "light" | "tint" | "specks" | "dither" | "zoom";

export type Editor =
  | { phase: "opening" | "failed" }
  | {
      phase: "ready";
      photo: BackdropPhoto;
      values: EditorValues;
      /** What the person gets for what they ask now: the treatments, and each slider's floor. */
      got: Edited;
      /** The copy to show in the preview. */
      uri: string;
      /** A copy is being made. */
      baking: boolean;
      look: Look;
      setLook: (look: Look) => void;
      tint: string | null;
      setTint: (color: string | null) => void;
      /** The picture's own colours, for the tint. */
      swatches: readonly string[];
      /** A slider crossed a step, or was let go: `value` is where it is (the slider's own number, told as it moves). */
      moved: (which: Slider, released: boolean, value: number) => void;
      /** Which sliders rest on their floor (the editor says "Kept readable" there). */
      onFloor: { blur: boolean; dark: boolean; light: boolean };
      focal: Focal;
      setFocal: (focal: Focal) => void;
      reset: () => void;
      /**
       * Sets several of the editor's values at once, as if each slider had been moved there and let go (a recipe: design/backdrop/edit.ts holds
       * every one of them to the floors, as it does a finger's).
       */
      apply: (recipe: Recipe) => void;
      /** "Let Sylo enhance this": where the ask stands, and its two presses. */
      enhancing: Enhancing;
      enhance: () => void;
      cancelEnhance: () => void;
      /** Puts back what the person had before Sylo's recipe was applied; there only until they move something themselves. */
      undoEnhance: (() => void) | null;
      /** Keeps what was made. Resolves once it is on show (false: it could not be). */
      done: () => Promise<boolean>;
      saving: boolean;
    };

const near = (a: number, b: number) => Math.abs(a - b) < 0.0015;

/** `about`: what the editor's screen knows that Sylo is told with the picture (the person's highlight colour; a phone's screen or a computer's window). */
export function useBackgroundEditor(told: {
  highlight: string;
  shape: "phone" | "wide";
  /** The kept picture to edit (the row its Edit sits under), whether or not it is on show; none: the picture on show. */
  id?: string;
  /** It is the picture for the device's dark mode: it opens on its dark look, the one it is shown in. */
  night?: boolean;
}): Editor {
  const { scheme } = useTheme();
  const about = useRef(told);
  about.current = told;
  const [editing, setEditing] = useState<Editing | null | undefined>(undefined);
  const [got, setGot] = useState<Edited | null>(null);
  const [baked, setBaked] = useState<(Baked & { blur: number; dither: number }) | null>(null);
  const [baking, setBaking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [look, setLook] = useState<Look>("dark");
  const [tint, setTintColor] = useState<string | null>(null);
  const [onFloor, setOnFloor] = useState({ blur: true, dark: true, light: true });
  // the picture's own colours, read once from the picture as it is (a tint would colour them)
  const [swatches, setSwatches] = useState<readonly string[]>([]);

  const blur = useSharedValue(0);
  const dark = useSharedValue(0);
  const light = useSharedValue(0);
  const tintStrength = useSharedValue(0);
  const tintR = useSharedValue(0);
  const tintG = useSharedValue(0);
  const tintB = useSharedValue(0);
  const tintShown = useSharedValue(0);
  const grain = useSharedValue(0);
  const dither = useSharedValue(0);
  const zoom = useSharedValue(1);
  // The editor's numbers, as JavaScript knows them: what is asked, planned and kept is read from HERE, never back from a shared value. A shared
  // value set from JavaScript is applied on the UI thread a moment later on a phone, and read before that it is still the old one: a picture
  // edited a second time opened with its own Dim and Soften read as nothing and put back on their floors. The shared values are how the
  // sliders and the preview are drawn; a slider tells its number as it moves (`moved`).
  // (Grain is `specks` here, as it is among the sliders: the plain word in quotes is read as an icon's name by the web's icon font check)
  const nums = useRef({ blur: 0, dark: 0, light: 0, tint: 0, specks: 0, dither: 0, zoom: 1 });
  const shown = { blur, dark, light, tint: tintStrength, specks: grain, dither, zoom };
  const put = useCallback(
    (which: keyof typeof nums.current, to: number) => {
      nums.current[which] = to;
      shown[which].set(to);
    },
    // the shared values are the same ones for the screen's life
    [],
  );

  // which of the three the person has set themself: the others follow their floor
  const asked = useRef({ blur: false, dark: false, light: false });
  const tintRef = useRef<string | null>(null);
  const focal = useRef<Focal>({ x: 0.5, y: 0.5 });
  const [focalAt, setFocalAt] = useState<Focal>({ x: 0.5, y: 0.5 });
  const live = useRef(true);
  const editingRef = useRef<Editing | null>(null);
  const bakeTurn = useRef(0);
  /** The copy being made now (its softening and dithering), until it lands. */
  const making = useRef<{ blur: number; dither: number } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const wantsNow = useCallback((): Wants => {
    const now = nums.current;
    return {
      focal: focal.current,
      tint: tintRef.current !== null && now.tint > 0.001 ? { color: tintRef.current, strength: Math.min(MAX_TINT, now.tint) } : null,
      blur: asked.current.blur ? now.blur : null,
      dim: { dark: asked.current.dark ? now.dark : null, light: asked.current.light ? now.light : null },
      grain: now.specks,
      dither: now.dither,
    };
  }, []);

  /** The floors for what is asked now; the sliders are brought to what was got; the shown copy is made again if its softening or dots changed. */
  const replan = useCallback((): Edited | null => {
    const open = editingRef.current;
    if (open === null) return null;
    const wants = wantsNow();
    const next = edited(open.small, wants, "normal", open.mid);
    put("blur", next.dark.blur);
    put("dark", next.dark.dim);
    if (next.light !== null) put("light", next.light.dim);
    // an ask the floor has passed is the floor's now, and follows it from here
    if (next.held.blur) asked.current.blur = false;
    if (next.held.dark) asked.current.dark = false;
    if (next.held.light) asked.current.light = false;
    setGot(next);
    setOnFloor({
      blur: near(next.dark.blur, next.range.blur[0]),
      dark: near(next.dark.dim, next.range.dark[0]),
      light: next.light !== null && next.range.light !== null && near(next.light.dim, next.range.light[0]),
    });
    setLook((was) => (next.light === null ? "dark" : was));
    return next;
  }, [wantsNow, put]);

  const bake = useCallback(async (softening: number, dots: number): Promise<Baked | null> => {
    const open = editingRef.current;
    if (open === null) return null;
    const turn = ++bakeTurn.current;
    making.current = { blur: softening, dither: dots };
    setBaking(true);
    try {
      const made = await open.bake(softening, dots);
      // a later ask is already being made: this one is let go by the next (the editor keeps one copy at a time)
      if (!live.current || turn !== bakeTurn.current) return made;
      setBaked({ ...made, blur: softening, dither: dots });
      return made;
    } catch {
      return null;
    } finally {
      if (turn === bakeTurn.current) making.current = null;
      if (live.current && turn === bakeTurn.current) setBaking(false);
    }
  }, []);

  const bakedRef = useRef(baked);
  bakedRef.current = baked;
  /** Makes the shown copy again where what is baked into it is not what is asked now. */
  const rebake = useCallback(
    (next: Edited) => {
      const open = editingRef.current;
      if (open === null) return;
      const dots = nums.current.dither;
      // what the copy will be: the one being made where one is (an Undo or a Reset while Sylo's copy was still being made asked for nothing new,
      // and that copy then landed over the values put back), else the one shown
      const has = making.current ?? bakedRef.current ?? { blur: open.photo.dark.blur, dither: open.photo.dither ?? 0 };
      if (near(has.blur, next.dark.blur) && near(has.dither, dots)) return;
      void bake(next.dark.blur, dots);
    },
    [bake],
  );

  // Opened once; let go when the screen closes. A page opened straight at this screen is here before the keys are (the picture on show is still
  // its stand-in colour): the picture is asked for again as it arrives, for a few seconds, before the screen says it cannot be opened.
  useEffect(() => {
    live.current = true;
    let tries = 0;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      void beginEdit(told.id).then(arrived);
    };
    const stopWatching = useBackdrop.subscribe((now, was) => {
      if (editingRef.current === null && now.photo !== null && now.photo.uri !== was.photo?.uri) open();
    });
    const arrived = (open_: Editing | null) => {
      const open = open_;
      if (!live.current || editingRef.current !== null) {
        open?.close();
        return;
      }
      if (open === null && tries < WAIT_TRIES) {
        tries += 1;
        clearTimeout(waiting);
        waiting = setTimeout(() => {
          if (live.current && editingRef.current === null) void beginEdit(told.id).then(arrived);
        }, WAIT_MS);
        return;
      }
      editingRef.current = open;
      if (open !== null) {
        const wants = wantsOf(open.photo);
        asked.current = { blur: wants.blur !== null, dark: wants.dim.dark !== null, light: wants.dim.light !== null };
        focal.current = wants.focal;
        setFocalAt(wants.focal);
        put("zoom", zoomOf(wants.focal));
        tintRef.current = wants.tint?.color ?? null;
        setTintColor(tintRef.current);
        if (wants.tint !== null) {
          const { rgb } = parseColor(wants.tint.color);
          tintR.set(rgb[0]);
          tintG.set(rgb[1]);
          tintB.set(rgb[2]);
          put("tint", wants.tint.strength);
          tintShown.set(wants.tint.strength);
        }
        put("blur", wants.blur ?? open.photo.dark.blur);
        put("dark", open.photo.dark.dim);
        put("light", open.photo.light?.dim ?? 0);
        put("specks", wants.grain);
        put("dither", wants.dither);
        setSwatches(measure(open.small).swatches);
        setLook(open.photo.light !== null && scheme === "light" && told.night !== true ? "light" : "dark");
        replan();
      }
      setEditing(open);
    };
    open();
    return () => {
      live.current = false;
      asking.current?.cancel();
      asking.current = null;
      stopWatching();
      clearTimeout(waiting);
      clearTimeout(settle.current);
      editingRef.current?.close();
      editingRef.current = null;
    };
    // once: the picture asked for (or the one on show) as the editor opens
  }, []);

  // ── Undo after Sylo's recipe: what the person had just before it, until they move something themselves
  type Before = { nums: typeof nums.current; asked: typeof asked.current; tint: string | null; focal: Focal };
  const before = useRef<Before | null>(null);
  const [undoable, setUndoable] = useState(false);
  const snapshot = useCallback((): Before => ({ nums: { ...nums.current }, asked: { ...asked.current }, tint: tintRef.current, focal: focal.current }), []);
  const forgetBefore = useCallback(() => {
    if (before.current === null) return;
    before.current = null;
    setUndoable(false);
  }, []);
  const moved = useCallback(
    (which: Slider, released: boolean, value: number) => {
      // a move of the person's own after Sylo's recipe: Undo would jump over it, so it goes
      forgetBefore();
      // the slider moved its own shared value under the finger: its number is told here, and kept
      if (Number.isFinite(value)) nums.current[which] = value;
      if (which === "blur" || which === "dark" || which === "light") asked.current[which] = true;
      if (which === "tint") tintShown.set(tintRef.current === null ? 0 : nums.current.tint);
      if (which === "zoom") {
        // the slider's zoom is the point's: handed to the preview, which places the picture again for it
        focal.current = pointOf({ ...focal.current, zoom: nums.current.zoom });
        setFocalAt(focal.current);
      }
      // the veil's own slider moves no floor: nothing to work out until it is let go
      if ((which === "dark" || which === "light") && !released) return;
      clearTimeout(settle.current);
      const run = () => {
        const next = replan();
        if (next !== null) rebake(next);
      };
      if (released) run();
      else settle.current = setTimeout(run, SETTLE_MS);
    },
    [replan, rebake, tintShown, forgetBefore],
  );

  const setTint = useCallback(
    (color: string | null) => {
      forgetBefore();
      tintRef.current = color;
      setTintColor(color);
      if (color !== null) {
        const { rgb } = parseColor(color);
        tintR.set(rgb[0]);
        tintG.set(rgb[1]);
        tintB.set(rgb[2]);
        if (nums.current.tint < 0.02) put("tint", FIRST_TINT);
      }
      tintShown.set(color === null ? 0 : nums.current.tint);
      // a tint can move the softening's floor: the copy on show is made again where it did
      const next = replan();
      if (next !== null) rebake(next);
    },
    [replan, rebake, put, tintR, tintG, tintB, tintShown, forgetBefore],
  );

  const setFocal = useCallback(
    (next: Focal) => {
      forgetBefore();
      const before = focal.current;
      focal.current = pointOf(next);
      put("zoom", zoomOf(focal.current));
      // zoomed in, the floors answer for the part that is shown: moving the picture or the zoom moves that part
      if (zoomOf(before) > 1 || zoomOf(focal.current) > 1) {
        const got = replan();
        if (got !== null) rebake(got);
      }
    },
    [replan, rebake, put, forgetBefore],
  );

  const reset = useCallback(() => {
    forgetBefore();
    asked.current = { blur: false, dark: false, light: false };
    tintRef.current = null;
    setTintColor(null);
    put("tint", 0);
    tintShown.set(0);
    put("specks", 0);
    put("dither", 0);
    const next = replan();
    if (next !== null) rebake(next);
  }, [replan, rebake, put, tintShown, forgetBefore]);

  const apply = useCallback(
    (recipe: Recipe) => {
      const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
      if (num(recipe.blur)) {
        asked.current.blur = true;
        put("blur", recipe.blur);
      }
      if (num(recipe.dark)) {
        asked.current.dark = true;
        put("dark", recipe.dark);
      }
      if (num(recipe.light)) {
        asked.current.light = true;
        put("light", recipe.light);
      }
      if (num(recipe.grain)) put("specks", Math.min(MAX_GRAIN, Math.max(0, recipe.grain)));
      if (num(recipe.dither)) put("dither", Math.min(1, Math.max(0, recipe.dither)));
      if (recipe.tint !== undefined) {
        const tinted = recipe.tint !== null && /^#[0-9A-Fa-f]{6}$/.test(recipe.tint.color) && num(recipe.tint.strength) ? recipe.tint : null;
        tintRef.current = tinted?.color ?? null;
        setTintColor(tintRef.current);
        if (tinted !== null) {
          const { rgb } = parseColor(tinted.color);
          tintR.set(rgb[0]);
          tintG.set(rgb[1]);
          tintB.set(rgb[2]);
          put("tint", Math.min(MAX_TINT, Math.max(0, tinted.strength)));
        }
        tintShown.set(tinted === null ? 0 : nums.current.tint);
      }
      if (recipe.focal !== undefined && num(recipe.focal.x) && num(recipe.focal.y)) {
        // a recipe moves the point; the zoom is the person's own
        const point = pointOf({ ...focal.current, x: recipe.focal.x, y: recipe.focal.y });
        focal.current = point;
        setFocalAt(point);
      }
      const next = replan();
      if (next !== null) rebake(next);
    },
    [replan, rebake, put, tintR, tintG, tintB, tintShown],
  );

  // ── "Let Sylo enhance this": one ask at a time, a budget, a way out, and one more try
  const [enhancing, setEnhancing] = useState<Enhancing>({ state: "idle" });
  const undoEnhance = useCallback(() => {
    const was = before.current;
    if (was === null) return;
    before.current = null;
    setUndoable(false);
    asked.current = { ...was.asked };
    for (const key of Object.keys(was.nums) as (keyof Before["nums"])[]) put(key, was.nums[key]);
    tintRef.current = was.tint;
    setTintColor(was.tint);
    if (was.tint !== null) {
      const { rgb } = parseColor(was.tint);
      tintR.set(rgb[0]);
      tintG.set(rgb[1]);
      tintB.set(rgb[2]);
    }
    tintShown.set(was.tint === null ? 0 : was.nums.tint);
    focal.current = was.focal;
    setFocalAt(was.focal);
    setEnhancing({ state: "idle" });
    const next = replan();
    if (next !== null) rebake(next);
  }, [put, replan, rebake, tintR, tintG, tintB, tintShown]);

  const asking = useRef<{ cancel: () => void } | null>(null);
  const tries = useRef(0);
  const enhance = useCallback(() => {
    const open = editingRef.current;
    if (open === null || asking.current !== null) return;
    setEnhancing({ state: "working" });
    tries.current += 1;
    const mine: { cancel: () => void } = { cancel: () => undefined };
    asking.current = mine;
    void (async () => {
      let asked: Asked;
      try {
        const wants = wantsNow();
        const brief = briefOf(open.photo, open.small, edited(open.small, wants, "normal", open.mid), wants, {
          ...about.current,
          picture: await open.look(),
        });
        if (asking.current !== mine) return;
        const ask = askForRecipe(askSylo, brief);
        mine.cancel = ask.cancel;
        asked = await ask.result;
      } catch {
        asked = { ok: false, why: "invalid" };
      }
      if (!live.current || asking.current !== mine) return;
      asking.current = null;
      if (asked.ok) {
        tries.current = 0;
        // what the person had, every slider, the tint and the point kept in view: Undo puts it back as it was
        before.current = snapshot();
        setUndoable(true);
        apply(asked.recipe);
        setEnhancing({ state: "done", ...(asked.recipe.note !== undefined ? { note: asked.recipe.note } : {}) });
      } else if (asked.why === "cancelled") {
        setEnhancing({ state: "idle" });
      } else {
        // one more try is worth it after a timeout or an answer that was no recipe; not where there is nobody to ask, or nothing to pay for it with
        if (asked.why === "unavailable" || asked.why === "sparks") tries.current = Math.max(0, tries.current - 1);
        setEnhancing({ state: "failed", why: asked.why, again: asked.why !== "unavailable" && asked.why !== "sparks" && tries.current < 2 });
      }
    })();
  }, [wantsNow, apply]);
  const cancelEnhance = useCallback(() => {
    const ask = asking.current;
    asking.current = null;
    ask?.cancel();
    // a try the person stopped themself is not one of the two
    if (ask !== null) tries.current = Math.max(0, tries.current - 1);
    setEnhancing({ state: "idle" });
  }, []);

  const done = useCallback(async (): Promise<boolean> => {
    const open = editingRef.current;
    if (open === null) return false;
    clearTimeout(settle.current);
    setSaving(true);
    try {
      const wants = wantsNow();
      const final = edited(open.small, wants, "normal", open.mid);
      let copy: Baked | undefined;
      if (needsBake(open.photo, final, wants)) {
        const has = bakedRef.current;
        copy =
          has !== null && near(has.blur, final.dark.blur) && near(has.dither, wants.dither) ? has : ((await bake(final.dark.blur, wants.dither)) ?? undefined);
        if (copy === undefined) return false;
      }
      return await finishEdit(open, wants, final, copy);
    } finally {
      if (live.current) setSaving(false);
    }
  }, [wantsNow, bake]);

  if (editing === undefined) return { phase: "opening" };
  if (editing === null || got === null) return { phase: "failed" };
  return {
    phase: "ready",
    photo: editing.photo,
    values: { blur, dark, light, tintStrength, tintR, tintG, tintB, tintShown, grain, dither, zoom },
    got,
    uri: baked?.uri ?? editing.photo.uri,
    baking,
    look,
    setLook,
    tint,
    setTint,
    swatches,
    moved,
    onFloor,
    focal: focalAt,
    setFocal,
    reset,
    apply,
    enhancing,
    enhance,
    cancelEnhance,
    undoEnhance: undoable ? undoEnhance : null,
    done,
    saving,
  };
}
